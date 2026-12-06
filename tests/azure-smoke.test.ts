import { describe, expect, it } from "vitest";
import { runAzureSmoke } from "@/lib/openrouter/azure-smoke";

const env = { AZURE_FOUNDRY_KEY: "az", AZURE_FOUNDRY_OPENAI_ENDPOINT: "https://x.openai.azure.com/openai/v1" };
/** A second, deploymentless model, to exercise the "not ready" path. */
const envWithMini = { ...env, MODEL_SOLVE: "openai/gpt-5-mini" };

function fakeFetch(fail: (model: string) => string | null = () => null) {
  const bodies: Record<string, unknown>[] = [];
  const impl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const problem = fail(String(body.model));
    if (problem) return new Response(JSON.stringify({ error: { message: problem } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 40, completion_tokens: 10 } }), { status: 200 });
  }) as typeof fetch;
  return { impl, bodies };
}

describe("Azure smoke check", () => {
  it("refuses to run without --yes and makes no call", async () => {
    const { impl, bodies } = fakeFetch();
    const lines: string[] = [];
    const result = await runAzureSmoke({ argv: [], env, fetchImpl: impl, log: (l) => lines.push(l) });
    expect(result.ok).toBe(false);
    expect(lines.join("\n")).toMatch(/--yes/);
    expect(bodies).toHaveLength(0);
  });

  it("makes one tiny structured call per distinct preset model and prints tokens and cost", async () => {
    const { impl, bodies } = fakeFetch();
    const lines: string[] = [];
    const result = await runAzureSmoke({ argv: ["--yes"], env, fetchImpl: impl, log: (l) => lines.push(l) });
    expect(result.ok).toBe(true);
    expect(bodies.map((b) => b.model).sort()).toEqual(["DeepSeek-V4.1-Flash"]);
    for (const body of bodies) {
      expect(body.max_completion_tokens).toBe(30);
      const schema = (body.response_format as { json_schema: { schema: { properties: object } } }).json_schema.schema;
      expect(Object.keys(schema.properties)).toHaveLength(1);
    }
    const out = lines.join("\n");
    expect(out).toMatch(/DeepSeek-V4.1-Flash.*ok/);
    expect(out).toMatch(/40/);
    expect(out).toMatch(/\$/);
    expect(result.total_usd).toBeGreaterThan(0);
    expect(result.total_usd).toBeLessThan(0.01);
  });

  it("reports a failing model and carries on with the rest", async () => {
    const { impl, bodies } = fakeFetch((m) => (m.startsWith("DeepSeek") ? "The SKU 'GlobalStandard' is not supported" : null));
    const lines: string[] = [];
    const result = await runAzureSmoke({ argv: ["--yes"], env: envWithMini, fetchImpl: impl, log: (l) => lines.push(l) });
    expect(result.ok).toBe(false);
    expect(bodies).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/Deploy DeepSeek-V4.1-Flash in Azure AI Foundry/);
  });

  it("reports gpt-5-mini as not ready yet on Azure's insufficient instant-inference quota error", async () => {
    const { impl } = fakeFetch((m) => (m === "gpt-5-mini" ? "Insufficient quota available for instant inference." : null));
    const lines: string[] = [];
    const result = await runAzureSmoke({ argv: ["--yes"], env: envWithMini, fetchImpl: impl, log: (l) => lines.push(l) });
    expect(lines.join("\n")).toMatch(/gpt-5-mini.*not ready yet/);
    expect(result.ok).toBe(true);
    expect(result.not_ready).toEqual(["openai/gpt-5-mini"]);
  });

  it("reports gpt-5-mini as not ready yet while its quota is initializing, without failing the run", async () => {
    const { impl, bodies } = fakeFetch((m) => (m === "gpt-5-mini" ? "Instant inference quota is still being initialized. Please retry later." : null));
    const lines: string[] = [];
    const result = await runAzureSmoke({ argv: ["--yes"], env: envWithMini, fetchImpl: impl, log: (l) => lines.push(l) });
    expect(bodies).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/gpt-5-mini.*not ready yet/);
    expect(result.ok).toBe(true);
    expect(result.not_ready).toEqual(["openai/gpt-5-mini"]);
  });
});
