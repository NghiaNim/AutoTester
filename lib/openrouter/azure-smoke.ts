import { z } from "zod";
import { loadModelConfig } from "@/lib/config/models";
import { NOT_READY, createAzureClient, parseAzurePrices } from "./azure";

type Env = Record<string, string | undefined>;

/** The smoke check stops paying past this, whatever happens. */
const SMOKE_CAP_USD = 0.01;
export const Pong = z.object({ ok: z.boolean() });

export type SmokeResult = { ok: boolean; total_usd: number; not_ready: string[] };

/**
 * One tiny structured call per distinct model in the Azure preset (after `MODEL_<ROLE>` overrides). Costs real money,
 * so it refuses to run without `--yes`. A model whose quota is still initializing is "not ready yet", not a failure.
 */
export async function runAzureSmoke(input: { argv: string[]; env: Env; fetchImpl?: typeof fetch; log: (line: string) => void }): Promise<SmokeResult> {
  const { env, log } = input;
  if (!input.argv.includes("--yes")) {
    log(`This makes one paid call per Azure preset model (under $${SMOKE_CAP_USD} in total). Rerun with --yes: npm run azure:smoke -- --yes`);
    return { ok: false, total_usd: 0, not_ready: [] };
  }
  const models = loadModelConfig({ ...env, LLM_PROVIDER: "azure" });
  if (models.error !== null) {
    log(models.error);
    return { ok: false, total_usd: 0, not_ready: [] };
  }
  const prices = parseAzurePrices(env.AZURE_PRICES);
  if (prices.error !== null) {
    log(prices.error);
    return { ok: false, total_usd: 0, not_ready: [] };
  }

  // Token counts are not part of the client's result, so read them off the responses as they pass.
  const tokens = { prompt: 0, completion: 0 };
  const baseFetch = input.fetchImpl ?? fetch;
  const countingFetch = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const response = await baseFetch(url, init);
    const body = (await response.clone().json().catch(() => ({}))) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
    tokens.prompt += body.usage?.prompt_tokens ?? 0;
    tokens.completion += body.usage?.completion_tokens ?? 0;
    return response;
  }) as typeof fetch;

  const client = createAzureClient({
    apiKey: env.AZURE_FOUNDRY_KEY?.trim(),
    endpoint: env.AZURE_FOUNDRY_OPENAI_ENDPOINT,
    prices: prices.data,
    budgetUsd: SMOKE_CAP_USD,
    fresh: true,
    fetchImpl: countingFetch,
  });

  const distinct = [...new Set(Object.values(models.data).map((role) => role.model))];
  let failed = 0;
  const notReady: string[] = [];
  for (const model of distinct) {
    const before = client.spend().total_usd;
    tokens.prompt = 0;
    tokens.completion = 0;
    const result = await client.structured({
      role: "solve",
      model,
      temperature: 0,
      system: 'Reply with {"ok": true}.',
      user: [{ type: "text", text: "Ping." }],
      schema: Pong,
      schema_name: "pong",
      prompt_version: "azure-smoke-v1",
      max_tokens: 30,
      fresh: true,
    });
    const cost = client.spend().total_usd - before;
    const used = `tokens ${tokens.prompt} in / ${tokens.completion} out  cost $${cost.toFixed(6)}`;
    if (result.error === null) {
      log(`${model}  ok  ${used}`);
    } else if (result.error.includes(NOT_READY)) {
      notReady.push(model);
      log(`${model}  not ready yet  (${result.error})`);
    } else {
      failed++;
      log(`${model}  error  ${used}  (${result.error})`);
    }
  }
  const total = client.spend().total_usd;
  log(`Total: $${total.toFixed(6)} over ${client.spend().calls} paid call(s).`);
  return { ok: failed === 0, total_usd: total, not_ready: notReady };
}
