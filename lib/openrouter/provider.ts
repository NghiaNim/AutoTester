import { resolveProvider } from "@/lib/config/models";
import { Result, err, ok } from "@/lib/utils/result";
import { createAzureClient, parseAzurePrices } from "./azure";
import { type ClientOptions, type LlmClient, createOpenRouterClient } from "./client";

type Env = Record<string, string | undefined>;

/** The model client for the provider the environment selects (`LLM_PROVIDER`, else Azure when `AZURE_FOUNDRY_KEY` is set). */
export function createLlmClient(env: Env, options: ClientOptions): Result<LlmClient> {
  const provider = resolveProvider(env);
  if (provider.error !== null) return err(provider.error, provider.status);
  if (provider.data === "openrouter") return ok(createOpenRouterClient({ ...options, apiKey: env.OPENROUTER_KEY }));
  const prices = parseAzurePrices(env.AZURE_PRICES);
  if (prices.error !== null) return err(prices.error, prices.status);
  return ok(createAzureClient({ ...options, apiKey: env.AZURE_FOUNDRY_KEY?.trim(), endpoint: env.AZURE_FOUNDRY_OPENAI_ENDPOINT, prices: prices.data }));
}

/** The key the selected provider needs, for "not set" warnings. */
export function providerKeyName(env: Env): string {
  return resolveProvider(env).data === "azure" ? "AZURE_FOUNDRY_KEY" : "OPENROUTER_KEY";
}
