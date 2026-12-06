import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createMemoryCache } from "@/lib/openrouter/cache";
import { StructuredRequest, createOpenRouterClient } from "@/lib/openrouter/client";

const Schema = z.object({ answer: z.string() });

const request: StructuredRequest<z.infer<typeof Schema>> = {
  role: "solve",
  model: "openai/test",
  temperature: 0,
  system: "Answer.",
  user: [{ type: "text", text: "What is 2 + 2?" }],
  schema: Schema,
  schema_name: "answer",
  prompt_version: "v1",
};

type Reply = {
  status?: number;
  content?: string | null;
  finish_reason?: string;
  cost?: number;
  error?: string;
  retryAfter?: string;
};

function fakeFetch(replies: Reply[]) {
  const calls: { body: Record<string, unknown>; auth: string }[] = [];
  const impl = (async (_url: unknown, init?: RequestInit) => {
    calls.push({ body: JSON.parse(String(init?.body)), auth: String((init?.headers as Record<string, string>).Authorization) });
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    const payload = reply.error
      ? { error: { message: reply.error } }
      : { choices: [{ finish_reason: reply.finish_reason ?? "stop", message: { content: reply.content } }], usage: { cost: reply.cost ?? 0 } };
    const headers = reply.retryAfter ? { "Retry-After": reply.retryAfter } : undefined;
    return new Response(JSON.stringify(payload), { status: reply.status ?? 200, headers });
  }) as typeof fetch;
  return { impl, calls };
}

function recordingSleep() {
  const waits: number[] = [];
  return { waits, sleep: async (ms: number) => void waits.push(ms) };
}

const noSleep = async () => {};
const good: Reply = { content: '{"answer":"4"}', cost: 0.01 };

describe("OpenRouter client", () => {
  it("returns validated structured output and records spend", async () => {
    const { impl, calls } = fakeFetch([good]);
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl });
    const result = await client.structured(request);
    expect(result.data?.value).toEqual({ answer: "4" });
    expect(calls[0]!.auth).toBe("Bearer k");
    expect(calls[0]!.body.model).toBe("openai/test");
    expect((calls[0]!.body.response_format as { type: string }).type).toBe("json_schema");
    expect(client.spend()).toMatchObject({ total_usd: 0.01, calls: 1, cached_calls: 0 });
  });

  it("answers an unchanged request from the cache at no cost", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    const first = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache });
    await first.structured(request);
    const second = createOpenRouterClient({ apiKey: undefined, fetchImpl: impl, cache });
    const result = await second.structured(request);
    expect(result.data?.meta).toMatchObject({ cached: true, cost_usd: 0 });
    expect(calls).toHaveLength(1);
    expect(second.spend()).toMatchObject({ total_usd: 0, cached_calls: 1 });
  });

  it("misses the cache when the prompt, model or prompt version changes", async () => {
    const { impl, calls } = fakeFetch([good]);
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache: createMemoryCache() });
    await client.structured(request);
    await client.structured({ ...request, user: [{ type: "text", text: "What is 3 + 3?" }] });
    await client.structured({ ...request, model: "google/test" });
    await client.structured({ ...request, prompt_version: "v2" });
    expect(calls).toHaveLength(4);
  });

  it("calls the model again on a fresh run even when cached", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache }).structured(request);
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache, fresh: true }).structured(request);
    expect(calls).toHaveLength(2);
  });

  it("a request marked fresh calls the model even when cached, and leaves the cached answer in place", async () => {
    const { impl, calls } = fakeFetch([good, { content: '{"answer":"four"}', cost: 0.01 }]);
    const cache = createMemoryCache();
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache });
    await client.structured(request);
    const repeat = await client.structured({ ...request, fresh: true });
    expect(repeat.data?.value).toEqual({ answer: "four" });
    expect(repeat.data?.meta.cached).toBe(false);
    expect(calls).toHaveLength(2);
    // The repeat is not part of the request the model sees.
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    // A later ordinary request still replays the first answer: a repeat never replaces it.
    const again = await createOpenRouterClient({ apiKey: undefined, fetchImpl: impl, cache }).structured(request);
    expect(again.data?.value).toEqual({ answer: "4" });
    expect(client.spend()).toMatchObject({ calls: 2, cached_calls: 0, total_usd: 0.02 });
  });

  it("a fresh request is still refused at the spend cap", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache }).structured(request);
    const capped = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache, budgetUsd: 0 });
    expect((await capped.structured(request)).data?.meta.cached).toBe(true);
    expect((await capped.structured({ ...request, fresh: true })).error).toMatch(/Spend cap reached/);
    expect(calls).toHaveLength(1);
  });

  it("fails clearly when the key is missing", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await createOpenRouterClient({ apiKey: undefined, fetchImpl: impl }).structured(request);
    expect(result.error).toBe("OPENROUTER_KEY is not set");
    expect(calls).toHaveLength(0);
  });

  it("stops paying once the spend cap is reached", async () => {
    const { impl, calls } = fakeFetch([{ content: '{"answer":"4"}', cost: 20 }]);
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, budgetUsd: 30 });
    expect((await client.structured(request)).error).toBeNull();
    expect((await client.structured({ ...request, prompt_version: "v2" })).error).toBeNull();
    const third = await client.structured({ ...request, prompt_version: "v3" });
    expect(third.error).toMatch(/Spend cap reached/);
    expect(calls).toHaveLength(2);
  });

  it("retries rate limits and server errors, but not client errors", async () => {
    const flaky = fakeFetch([{ status: 429, error: "slow down" }, { status: 503, error: "busy" }, good]);
    const ok = await createOpenRouterClient({ apiKey: "k", fetchImpl: flaky.impl, sleep: noSleep }).structured(request);
    expect(ok.error).toBeNull();
    expect(flaky.calls).toHaveLength(3);

    const denied = fakeFetch([{ status: 401, error: "bad key" }]);
    const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: denied.impl, sleep: noSleep }).structured(request);
    expect(result.error).toMatch(/bad key/);
    expect(denied.calls).toHaveLength(1);
  });

  it("retries output that does not match the schema and never caches it", async () => {
    const { impl, calls } = fakeFetch([{ content: '{"wrong":1}', cost: 0.01 }, { content: "not json", cost: 0.01 }, good]);
    const cache = createMemoryCache();
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache, sleep: noSleep });
    const result = await client.structured(request);
    expect(result.data?.value).toEqual({ answer: "4" });
    expect(calls).toHaveLength(3);
    expect(client.spend().total_usd).toBeCloseTo(0.03);

    const bad = fakeFetch([{ content: '{"wrong":1}' }]);
    const failing = createOpenRouterClient({ apiKey: "k", fetchImpl: bad.impl, cache: createMemoryCache(), sleep: noSleep });
    expect((await failing.structured(request)).error).toMatch(/did not match the schema/);
  });

  it("sends images as image_url parts", async () => {
    const { impl, calls } = fakeFetch([good]);
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl }).structured({
      ...request,
      user: [{ type: "text", text: "Read this." }, { type: "image", data_url: "data:image/png;base64,AAAA" }],
    });
    const content = (calls[0]!.body.messages as { content: unknown }[])[1]!.content as { type: string }[];
    expect(content.map((p) => p.type)).toEqual(["text", "image_url"]);
  });

  it("says when the model spent its whole token budget before answering", async () => {
    const { impl, calls } = fakeFetch([{ content: null, finish_reason: "length" }]);
    const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, sleep: noSleep }).structured(request);
    expect(result.error).toMatch(/whole token budget/);
    expect(result.error).toMatch(/8000/);
    expect(calls).toHaveLength(3);
  });

  it("backs off longer after each rate limit", async () => {
    const { impl } = fakeFetch([{ status: 429, error: "slow down" }, { status: 429, error: "slow down" }, good]);
    const { waits, sleep } = recordingSleep();
    const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, sleep }).structured(request);
    expect(result.error).toBeNull();
    expect(waits).toEqual([1000, 4000]);
  });

  it("does not wait after the last attempt", async () => {
    const { impl } = fakeFetch([{ status: 429, error: "slow down" }]);
    const { waits, sleep } = recordingSleep();
    const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, sleep }).structured(request);
    expect(result.error).toMatch(/slow down/);
    expect(waits).toEqual([1000, 4000]);
  });

  it("waits as long as the service asks, up to a minute", async () => {
    const asked = fakeFetch([{ status: 429, error: "slow down", retryAfter: "7" }, good]);
    const first = recordingSleep();
    await createOpenRouterClient({ apiKey: "k", fetchImpl: asked.impl, sleep: first.sleep }).structured(request);
    expect(first.waits).toEqual([7000]);

    const tooLong = fakeFetch([{ status: 429, error: "slow down", retryAfter: "600" }, good]);
    const second = recordingSleep();
    await createOpenRouterClient({ apiKey: "k", fetchImpl: tooLong.impl, sleep: second.sleep }).structured(request);
    expect(second.waits).toEqual([60000]);
  });
});

describe("OpenRouter client: file parts", () => {
  const withFile = {
    ...request,
    user: [
      { type: "text" as const, text: "Read this." },
      { type: "file" as const, filename: "deck.pdf", data_url: "data:application/pdf;base64,JVBERg==" },
    ],
  };

  it("a file part is sent as an OpenRouter file with the native PDF engine", async () => {
    const { impl, calls } = fakeFetch([good]);
    const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: impl }).structured(withFile);
    expect(result.error).toBeNull();
    const body = calls[0]!.body as { messages: { content: unknown[] }[]; plugins?: unknown };
    expect(body.messages[1]!.content[1]).toEqual({ type: "file", file: { filename: "deck.pdf", file_data: "data:application/pdf;base64,JVBERg==" } });
    expect(body.plugins).toEqual([{ id: "file-parser", pdf: { engine: "native" } }]);
  });

  it("a request without files has no plugins", async () => {
    const { impl, calls } = fakeFetch([good]);
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl }).structured(request);
    expect(calls[0]!.body).not.toHaveProperty("plugins");
  });

  it("sends tagged unions as anyOf, which every provider accepts", async () => {
    const { impl, calls } = fakeFetch([{ content: '{"v":{"kind":"a"}}' }]);
    const union = z.object({ v: z.discriminatedUnion("kind", [z.object({ kind: z.literal("a") }), z.object({ kind: z.literal("b") })]) });
    await createOpenRouterClient({ apiKey: "k", fetchImpl: impl }).structured({ ...request, schema: union });
    const sent = JSON.stringify((calls[0]!.body as { response_format: unknown }).response_format);
    expect(sent).toContain("anyOf");
    expect(sent).not.toContain("oneOf");
  });

  it("a repeat number is part of the cache key only, never sent to the model", async () => {
    const { impl, calls } = fakeFetch([good]);
    const cache = createMemoryCache();
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, cache });
    await client.structured(request);
    await client.structured({ ...request, repeat: 1 });
    await client.structured({ ...request, repeat: 2 });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    expect(calls[2]!.body).toEqual(calls[0]!.body);
    // A rerun replays all three samples free.
    const rerun = createOpenRouterClient({ apiKey: undefined, fetchImpl: impl, cache });
    for (const r of [undefined, 1, 2]) expect((await rerun.structured({ ...request, repeat: r })).data?.meta.cached).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("refuses a non-finite or negative spend cap with a readable error", async () => {
    for (const budgetUsd of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      const { impl, calls } = fakeFetch([good]);
      const result = await createOpenRouterClient({ apiKey: "k", fetchImpl: impl, budgetUsd }).structured(request);
      expect(result.error).toMatch(/spend cap/i);
      expect(calls).toHaveLength(0);
    }
  });

  it("does not count a response without a cost as free", async () => {
    const impl = (async () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"answer":"4"}' } }], usage: {} }))) as typeof fetch;
    const client = createOpenRouterClient({ apiKey: "k", fetchImpl: impl, sleep: noSleep });
    const result = await client.structured(request);
    expect(result.error).toMatch(/cost unknown/);
    expect(client.spend().total_usd).toBe(0);
  });
});
