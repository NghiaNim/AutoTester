import { Result, err, ok } from "@/lib/utils/result";
import { type ClientOptions, type LlmClient, type StructuredRequest, createClient, jsonSchemaOf, wirePart } from "./client";

/** USD per million tokens: [input, output]. */
export type PriceTable = Record<string, [number, number]>;

/**
 * List estimates from the controller on 2026-12-06, keyed by Azure deployment or model name.
 * List estimate: check your invoice. Override or extend with `AZURE_PRICES`.
 */
export const AZURE_LIST_PRICES: PriceTable = {
  "DeepSeek-V4.1-Flash": [0.3, 1.2],
  "gpt-5-mini": [0.25, 2],
  "gpt-5-nano": [0.05, 0.4],
};

/** Models that reject a non-default temperature; it is left out of their requests. */
const NO_TEMPERATURE = /^(gpt-5|o\d)/i;

export type AzureOptions = ClientOptions & {
  apiKey: string | undefined;
  /** `AZURE_FOUNDRY_OPENAI_ENDPOINT`, of the form `https://<name>.openai.azure.com/openai/v1`. */
  endpoint: string | undefined;
  /** Prices that override or extend `AZURE_LIST_PRICES`. */
  prices?: PriceTable;
};

/** Parses `AZURE_PRICES`: JSON `{ "<model>": [input, output] }` in USD per million tokens. Unset means no overrides. */
export function parseAzurePrices(raw: string | undefined): Result<PriceTable> {
  if (!raw?.trim()) return ok({});
  const bad = err<PriceTable>('AZURE_PRICES must be JSON like {"<model>": [input, output]} in USD per million tokens', 400);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return bad;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bad;
  const table: PriceTable = {};
  for (const [model, pair] of Object.entries(parsed)) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return bad;
    table[model] = [pair[0], pair[1]];
  }
  return ok(table);
}

/** The Azure deployment or model name: the part of `family/model` after the slash. */
export function azureModelName(modelId: string): string {
  return modelId.slice(modelId.indexOf("/") + 1);
}

function priceOf(table: PriceTable, modelId: string): [number, number] | null {
  const name = azureModelName(modelId).toLowerCase();
  for (const [key, price] of Object.entries(table)) {
    if (key.toLowerCase() === name || key.toLowerCase() === modelId.toLowerCase()) return price;
  }
  return null;
}

/** Marks the message the smoke check reports as "not ready yet" rather than a failure. */
export const NOT_READY = "is not ready yet";

export function createAzureClient(options: AzureOptions): LlmClient {
  const prices: PriceTable = { ...AZURE_LIST_PRICES, ...options.prices };
  const endpoint = options.endpoint?.trim().replace(/\/+$/, "");
  const missing = !options.apiKey ? "AZURE_FOUNDRY_KEY is not set" : !endpoint ? "AZURE_FOUNDRY_OPENAI_ENDPOINT is not set" : null;

  return createClient(
    {
      url: `${endpoint}/chat/completions`,
      missing,
      headers: { "Content-Type": "application/json", "api-key": options.apiKey ?? "" },
      cacheTag: "azure",
      body<T>(request: StructuredRequest<T>) {
        const model = azureModelName(request.model);
        const maxTokens = request.max_tokens ?? 8000;
        const body = {
          model,
          ...(NO_TEMPERATURE.test(model) ? {} : { temperature: request.temperature }),
          max_completion_tokens: maxTokens,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user.map(wirePart) },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: request.schema_name, strict: true, schema: jsonSchemaOf(request.schema) },
          },
        };
        return { body, maxTokens };
      },
      preflight(request) {
        if (priceOf(prices, request.model)) return null;
        const name = azureModelName(request.model);
        return `No price is known for the Azure model ${name}, so its spend could not be counted. Add it to AZURE_PRICES, e.g. {"${name}": [input, output]} in USD per million tokens.`;
      },
      cost(data, request) {
        const [input, output] = priceOf(prices, request.model)!;
        const usage = data.usage;
        // No usage reported: count the whole output budget, so spend is never under-counted.
        if (usage?.prompt_tokens === undefined && usage?.completion_tokens === undefined) return ((request.max_tokens ?? 8000) * output) / 1e6;
        return ((usage.prompt_tokens ?? 0) * input + (usage.completion_tokens ?? 0) * output) / 1e6;
      },
      explain(message, _status, request) {
        const name = azureModelName(request.model);
        // Seen live: "Instant inference quota is still being initialized" and "Insufficient quota available for instant inference."
        if (/quota.*(initiali[sz]|instant inference)|instant inference.*quota/i.test(message)) {
          return {
            error: `${name} ${NOT_READY}: Azure has no instant-inference quota for it yet. Retry later, or deploy ${name} in Azure AI Foundry (see docs/hosting.md).`,
            retryable: false,
          };
        }
        if (/SKU .* is not supported|DeploymentNotFound|deployment .*(does not exist|not found)|not deployed|model_not_found|unknown_model/i.test(message)) {
          return { error: `Deploy ${name} in Azure AI Foundry (see docs/hosting.md)`, retryable: false };
        }
        return null;
      },
      retryBody(body, message, status) {
        if (status !== 400 || !/temperature/i.test(message) || !("temperature" in body)) return null;
        const rest = { ...body };
        delete rest.temperature;
        return rest;
      },
    },
    options,
  );
}
