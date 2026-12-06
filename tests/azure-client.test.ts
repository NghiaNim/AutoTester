import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AZURE_LIST_PRICES, AZURE_MAX_PDF_PAGES, createAzureClient, parseAzurePrices } from "@/lib/openrouter/azure";
import { createMemoryCache } from "@/lib/openrouter/cache";
import { StructuredRequest, createOpenRouterClient } from "@/lib/openrouter/client";
import { createLlmClient } from "@/lib/openrouter/provider";

const Schema = z.object({ answer: z.string() });
const ENDPOINT = "https://example-res.openai.azure.com/openai/v1";

const request: StructuredRequest<z.infer<typeof Schema>> = {
  role: "solve",
  model: "openai/gpt-5-mini",
  temperature: 0,
  system: "Answer.",
  user: [{ type: "text", text: "What is 2 + 2?" }],
  schema: Schema,
  schema_name: "answer",
  prompt_version: "v1",
};

type Reply = { status?: number; content?: string | null; usage?: { prompt_tokens: number; completion_tokens: number }; error?: string; code?: string };

function fakeFetch(replies: Reply[]) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const impl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    const payload = reply.error
      ? { error: { code: reply.code ?? "bad_request", message: reply.error } }
      : { choices: [{ finish_reason: "stop", message: { content: reply.content } }], usage: reply.usage ?? { prompt_tokens: 1000, completion_tokens: 500 } };
    return new Response(JSON.stringify(payload), { status: reply.status ?? 200 });
  }) as typeof fetch;
  return { impl, calls };
}

const noSleep = async () => {};
const good: Reply = { content: '{"answer":"4"}', usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } };
const prices = { "gpt-5-mini": [0.25, 2] as [number, number], "DeepSeek-V4.1-Flash": [0.3, 1.2] as [number, number] };

function client(impl: typeof fetch, extra: Partial<Parameters<typeof createAzureClient>[0]> = {}) {
  return createAzureClient({ apiKey: "az-key", endpoint: ENDPOINT, fetchImpl: impl, sleep: noSleep, prices, ...extra });
}

describe("Azure Foundry client: request shape", () => {
  it("posts to the v1 chat completions URL with the api-key header and the deployment name", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await client(impl).structured(request);
    expect(result.error).toBeNull();
    expect(result.data?.value).toEqual({ answer: "4" });
    expect(calls[0]!.url).toBe(`${ENDPOINT}/chat/completions`);
    expect(calls[0]!.headers["api-key"]).toBe("az-key");
    expect(calls[0]!.headers).not.toHaveProperty("Authorization");
    expect(calls[0]!.body.model).toBe("gpt-5-mini");
    // The model ID the pipeline sees keeps its family.
    expect(result.data?.meta.model).toBe("openai/gpt-5-mini");
  });

  it("tolerates a trailing slash on the endpoint", async () => {
    const { impl, calls } = fakeFetch([good]);
    await client(impl, { endpoint: `${ENDPOINT}/` }).structured(request);
    expect(calls[0]!.url).toBe(`${ENDPOINT}/chat/completions`);
  });

  it("sends a strict json_schema with anyOf, max_completion_tokens and no OpenRouter-only fields", async () => {
    const { impl, calls } = fakeFetch([{ content: '{"v":{"kind":"a"}}' }]);
    const union = z.object({ v: z.discriminatedUnion("kind", [z.object({ kind: z.literal("a") }), z.object({ kind: z.literal("b") })]) });
    await client(impl).structured({ ...request, schema: union, max_tokens: 1234 });
    const body = calls[0]!.body;
    const format = body.response_format as { type: string; json_schema: { strict: boolean; name: string } };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.strict).toBe(true);
    expect(format.json_schema.name).toBe("answer");
    expect(JSON.stringify(format)).toContain("anyOf");
    expect(JSON.stringify(format)).not.toContain("oneOf");
    expect(body.max_completion_tokens).toBe(1234);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("usage");
    expect(body).not.toHaveProperty("provider");
    expect(body).not.toHaveProperty("plugins");
  });

  it("sends images as data-URL image_url parts", async () => {
    const { impl, calls } = fakeFetch([good]);
    await client(impl).structured({ ...request, user: [{ type: "text", text: "Read this." }, { type: "image", data_url: "data:image/png;base64,AAAA" }] });
    const messages = calls[0]!.body.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: "system", content: "Answer." });
    expect(messages[1]!.content).toEqual([
      { type: "text", text: "Read this." },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
  });
});

describe("Azure Foundry client: temperature", () => {
  it("omits temperature for the gpt-5 family", async () => {
    const { impl, calls } = fakeFetch([good]);
    await client(impl).structured({ ...request, temperature: 0.7 });
    expect(calls[0]!.body).not.toHaveProperty("temperature");
  });

  it("sends temperature for a model that accepts it", async () => {
    const { impl, calls } = fakeFetch([good]);
    await client(impl).structured({ ...request, model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0.7 });
    expect(calls[0]!.body.temperature).toBe(0.7);
  });

  it("retries once without temperature when the service rejects it", async () => {
    const { impl, calls } = fakeFetch([
      { status: 400, error: "Unsupported value: 'temperature' does not support 0.7 with this model. Only the default (1) value is supported." },
      good,
    ]);
    const result = await client(impl).structured({ ...request, model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0.7 });
    expect(result.error).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[0]!.body.temperature).toBe(0.7);
    expect(calls[1]!.body).not.toHaveProperty("temperature");
  });

  it("does not retry a 400 that is not about temperature", async () => {
    const { impl, calls } = fakeFetch([{ status: 400, error: "Invalid schema" }]);
    const result = await client(impl).structured({ ...request, model: "deepseek/DeepSeek-V4.1-Flash", temperature: 0.7 });
    expect(result.error).toMatch(/Invalid schema/);
    expect(calls).toHaveLength(1);
  });
});

describe("Azure Foundry client: spend", () => {
  it("computes cost from usage tokens and the price table", async () => {
    const { impl } = fakeFetch([{ content: '{"answer":"4"}', usage: { prompt_tokens: 2_000_000, completion_tokens: 500_000 } }]);
    const c = client(impl);
    const result = await c.structured(request);
    // 2M × $0.25/M + 0.5M × $2/M = $1.50
    expect(result.data?.meta.cost_usd).toBeCloseTo(1.5);
    expect(c.spend()).toMatchObject({ calls: 1, cached_calls: 0 });
    expect(c.spend().total_usd).toBeCloseTo(1.5);
    expect(c.spend().by_role.solve).toBeCloseTo(1.5);
  });

  it("refuses a model with no known price before any fetch", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await client(impl).structured({ ...request, model: "openai/gpt-unknown" });
    expect(result.error).toMatch(/gpt-unknown/);
    expect(result.error).toMatch(/AZURE_PRICES/);
    expect(calls).toHaveLength(0);
  });

  it("stops paying once the spend cap is reached", async () => {
    const { impl, calls } = fakeFetch([good]);
    const c = client(impl, { budgetUsd: 2 });
    expect((await c.structured(request)).error).toBeNull();
    expect((await c.structured({ ...request, prompt_version: "v2" })).error).toMatch(/Spend cap reached/);
    expect(calls).toHaveLength(1);
  });

  it("has a list price for every model in the Azure preset", async () => {
    const { AZURE_MODELS } = await import("@/lib/config/models");
    for (const { model } of Object.values(AZURE_MODELS)) expect(AZURE_LIST_PRICES[model.split("/")[1]!]).toBeDefined();
  });

  it("carries the controller's list estimates for the preset and gpt-5-nano", () => {
    expect(AZURE_LIST_PRICES["DeepSeek-V4.1-Flash"]).toEqual([0.3, 1.2]);
    expect(AZURE_LIST_PRICES["gpt-5-mini"]).toEqual([0.25, 2]);
    expect(AZURE_LIST_PRICES["gpt-5-nano"]).toEqual([0.05, 0.4]);
  });

  it("finds a price whatever the case of the deployment name", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await createAzureClient({ apiKey: "k", endpoint: ENDPOINT, fetchImpl: impl, sleep: noSleep }).structured({ ...request, model: "deepseek/deepseek-v4.1-flash" });
    expect(result.error).toBeNull();
    // 1M × $0.30/M + 1M × $1.20/M
    expect(result.data?.meta.cost_usd).toBeCloseTo(1.5);
    expect(calls[0]!.body.model).toBe("deepseek-v4.1-flash");
  });

  it("reads price overrides from AZURE_PRICES", () => {
    expect(parseAzurePrices(undefined).data).toEqual({});
    expect(parseAzurePrices('{"my-deploy":[0.1,0.4]}').data).toEqual({ "my-deploy": [0.1, 0.4] });
    expect(parseAzurePrices("not json").error).toMatch(/AZURE_PRICES/);
    expect(parseAzurePrices('{"m":[1]}').error).toMatch(/AZURE_PRICES/);
    expect(parseAzurePrices('{"m":[-1,2]}').error).toMatch(/AZURE_PRICES/);
  });

  it("fails clearly when the key or endpoint is missing", async () => {
    const { impl, calls } = fakeFetch([good]);
    expect((await client(impl, { apiKey: undefined }).structured(request)).error).toMatch(/AZURE_FOUNDRY_KEY/);
    expect((await client(impl, { endpoint: undefined }).structured(request)).error).toMatch(/AZURE_FOUNDRY_OPENAI_ENDPOINT/);
    expect(calls).toHaveLength(0);
  });
});

describe("Azure Foundry client: readable errors", () => {
  it("says to retry later while instant inference quota is being initialized", async () => {
    const { impl, calls } = fakeFetch([{ status: 429, error: "Instant inference quota is still being initialized for this subscription. Please retry later." }]);
    const result = await client(impl).structured(request);
    expect(result.error).toMatch(/quota/i);
    expect(result.error).toMatch(/gpt-5-mini/);
    expect(result.error).toMatch(/later/i);
    expect(calls).toHaveLength(1);
  });

  for (const status of [429, 403]) {
    it(`says gpt-5-mini is not ready on "Insufficient quota available for instant inference." (${status}), without retrying`, async () => {
      const { impl, calls } = fakeFetch([{ status, error: "Insufficient quota available for instant inference." }]);
      const result = await client(impl).structured(request);
      expect(result.error).toMatch(/gpt-5-mini is not ready yet/);
      expect(result.error).toMatch(/Deploy gpt-5-mini in Azure AI Foundry|deploy gpt-5-mini in Azure AI Foundry/);
      expect(calls).toHaveLength(1);
    });
  }

  it("says to deploy the model when the SKU is not supported", async () => {
    const { impl, calls } = fakeFetch([{ status: 400, error: "The SKU 'GlobalStandard' is not supported for model DeepSeek-V4.1-Flash." }]);
    const result = await client(impl).structured({ ...request, model: "deepseek/DeepSeek-V4.1-Flash" });
    expect(result.error).toBe("Deploy DeepSeek-V4.1-Flash in Azure AI Foundry (see docs/hosting.md)");
    expect(calls).toHaveLength(1);
  });

  it("says to deploy the model when the deployment does not exist", async () => {
    const { impl } = fakeFetch([{ status: 404, code: "DeploymentNotFound", error: "The API deployment for this resource does not exist." }]);
    const result = await client(impl).structured(request);
    expect(result.error).toBe("Deploy gpt-5-mini in Azure AI Foundry (see docs/hosting.md)");
  });
});

describe("Azure Foundry client: cache", () => {
  it("replays its own answers at no cost", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    await client(impl, { cache }).structured(request);
    const again = await client(impl, { cache, apiKey: undefined }).structured(request);
    expect(again.data?.meta).toMatchObject({ cached: true, cost_usd: 0 });
    expect(calls).toHaveLength(1);
  });

  it("never replays an OpenRouter answer as an Azure one", async () => {
    const or = fakeFetch([{ content: '{"answer":"from openrouter"}' }]);
    const cache = createMemoryCache();
    await createOpenRouterClient({ apiKey: "k", fetchImpl: or.impl, cache }).structured(request);
    const az = fakeFetch([good]);
    const result = await client(az.impl, { cache }).structured(request);
    expect(result.data?.meta.cached).toBe(false);
    expect(result.data?.value).toEqual({ answer: "4" });
    expect(az.calls).toHaveLength(1);
  });
});

describe("provider selection", () => {
  it("uses Azure when AZURE_FOUNDRY_KEY is set and LLM_PROVIDER is not", async () => {
    const { impl, calls } = fakeFetch([good]);
    const made = createLlmClient({ AZURE_FOUNDRY_KEY: "az", AZURE_FOUNDRY_OPENAI_ENDPOINT: ENDPOINT, OPENROUTER_KEY: "or" }, { fetchImpl: impl });
    expect(made.error).toBeNull();
    await made.data!.structured(request);
    expect(calls[0]!.url).toBe(`${ENDPOINT}/chat/completions`);
  });

  it("uses OpenRouter without an Azure key, or when LLM_PROVIDER says so", async () => {
    for (const env of [{ OPENROUTER_KEY: "or" }, { OPENROUTER_KEY: "or", AZURE_FOUNDRY_KEY: "az", LLM_PROVIDER: "openrouter" }]) {
      const { impl, calls } = fakeFetch([good]);
      await createLlmClient(env, { fetchImpl: impl }).data!.structured(request);
      expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(calls[0]!.headers.Authorization).toBe("Bearer or");
    }
  });

  it("refuses an unknown LLM_PROVIDER and malformed AZURE_PRICES", () => {
    expect(createLlmClient({ LLM_PROVIDER: "bedrock" }, {}).error).toMatch(/LLM_PROVIDER/);
    expect(createLlmClient({ AZURE_FOUNDRY_KEY: "az", AZURE_PRICES: "{" }, {}).error).toMatch(/AZURE_PRICES/);
  });

  it("lets AZURE_PRICES price a model the table does not know", async () => {
    const { impl, calls } = fakeFetch([good]);
    const made = createLlmClient({ AZURE_FOUNDRY_KEY: "az", AZURE_FOUNDRY_OPENAI_ENDPOINT: ENDPOINT, AZURE_PRICES: '{"my-deploy":[1,1]}' }, { fetchImpl: impl, sleep: noSleep });
    const result = await made.data!.structured({ ...request, model: "openai/my-deploy" });
    expect(result.error).toBeNull();
    expect(result.data?.meta.cost_usd).toBeCloseTo(2);
    expect(calls).toHaveLength(1);
  });
});

describe("Azure Foundry client: spend cap robustness", () => {
  it("refuses a NaN spend cap", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await client(impl, { budgetUsd: Number.NaN }).structured(request);
    expect(result.error).toMatch(/spend cap/i);
    expect(calls).toHaveLength(0);
  });
});

describe("Azure Foundry client: PDFs become page images", () => {
  const PDF = "data:application/pdf;base64,JVBERi0xLjQK";
  const pdfRequest = { ...request, user: [{ type: "text" as const, text: "File deck.pdf, pages 1 to 2." }, { type: "file" as const, filename: "deck.pdf", data_url: PDF }] };
  const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, n]);
  function rasterizer(pages = 2) {
    const seen: { bytes: Uint8Array; maxPages: number }[] = [];
    const rasterizePdf = async (bytes: Uint8Array, maxPages: number) => {
      seen.push({ bytes, maxPages });
      return { data: Array.from({ length: pages }, (_, i) => png(i + 1)), error: null, status: 200 } as const;
    };
    return { rasterizePdf, seen };
  }

  it("sends each PDF page as a labelled PNG image part, in order, and no file parts", async () => {
    const { impl, calls } = fakeFetch([good]);
    const r = rasterizer(2);
    const result = await client(impl, { rasterizePdf: r.rasterizePdf }).structured(pdfRequest);
    expect(result.error).toBeNull();
    expect(Buffer.from(r.seen[0]!.bytes).toString("latin1")).toBe("%PDF-1.4\n");
    expect(r.seen[0]!.maxPages).toBe(AZURE_MAX_PDF_PAGES);
    const content = (calls[0]!.body.messages as { content: { type: string }[] }[])[1]!.content;
    expect(JSON.stringify(content)).not.toContain('"file"');
    expect(content).toEqual([
      { type: "text", text: "File deck.pdf, pages 1 to 2." },
      { type: "text", text: "deck.pdf, page 1 of 2:" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(png(1)).toString("base64")}` } },
      { type: "text", text: "deck.pdf, page 2 of 2:" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(png(2)).toString("base64")}` } },
    ]);
  });

  it("does not render the PDF again on a cache hit", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    const r = rasterizer(1);
    await client(impl, { cache, rasterizePdf: r.rasterizePdf }).structured(pdfRequest);
    const again = await client(impl, { cache, rasterizePdf: r.rasterizePdf }).structured(pdfRequest);
    expect(again.data?.meta.cached).toBe(true);
    expect(r.seen).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("fails clearly, without a model call, when the PDF cannot be rendered", async () => {
    const { impl, calls } = fakeFetch([good]);
    const rasterizePdf = async () => ({ data: null, error: "deck.pdf has 30 pages; at most 20 can be sent at once", status: 413 }) as const;
    const result = await client(impl, { rasterizePdf }).structured(pdfRequest);
    expect(result.error).toMatch(/deck\.pdf.*30 pages/);
    expect(calls).toHaveLength(0);
  });

  it("says how many PDF pages one request may carry; OpenRouter states no limit", () => {
    expect(client(fakeFetch([good]).impl).pdfPagesPerRequest).toBe(AZURE_MAX_PDF_PAGES);
    expect(createOpenRouterClient({ apiKey: "k" }).pdfPagesPerRequest).toBeUndefined();
  });

  it("OpenRouter still sends the PDF as a file part", async () => {
    const or = fakeFetch([good]);
    await createOpenRouterClient({ apiKey: "k", fetchImpl: or.impl }).structured(pdfRequest);
    const content = (or.calls[0]!.body.messages as { content: unknown[] }[])[1]!.content;
    expect(content[1]).toEqual({ type: "file", file: { filename: "deck.pdf", file_data: PDF } });
  });
});

describe("Azure Foundry client: the service's own error text", () => {
  it("reads a top-level message", async () => {
    const impl = (async () => new Response(JSON.stringify({ message: "Invalid json schema: field 'anyOf': missing field 'type'" }), { status: 400, statusText: "Bad Request" })) as unknown as typeof fetch;
    const result = await client(impl).structured(request);
    expect(result.error).toBe("Model service error (400): Invalid json schema: field 'anyOf': missing field 'type'");
  });

  it("reads error.message", async () => {
    const impl = (async () => new Response(JSON.stringify({ error: { message: "Image too large" } }), { status: 400, statusText: "Bad Request" })) as unknown as typeof fetch;
    expect((await client(impl).structured(request)).error).toBe("Model service error (400): Image too large");
  });
});
