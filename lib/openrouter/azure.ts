import type { z } from "zod";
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

/** The JSON type of a `const` or `enum` value. */
function typeOfValue(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v === "string" || typeof v === "boolean" ? typeof v : "object";
}

/** A branch's `type`, inferred from its `const` or `enum` when it states none; the branch unchanged otherwise. */
function typed(branch: Record<string, unknown>): Record<string, unknown> {
  if ("type" in branch) return branch;
  if ("const" in branch) return { type: typeOfValue(branch.const), ...branch };
  if (Array.isArray(branch.enum) && branch.enum.length > 0) {
    const types = [...new Set(branch.enum.map(typeOfValue))];
    return { type: types.length === 1 ? types[0] : types, ...branch };
  }
  return branch;
}

/**
 * The response schema in the form Azure's DeepSeek deployments accept ("Invalid json schema: field 'anyOf': missing field
 * 'type'" otherwise): every `anyOf` branch carries a `type`. A branch that is itself only an `anyOf` (zod writes a
 * nullable union as anyOf [anyOf [...], null]) is spliced into its parent, and a `const` or `enum` branch gets the type
 * of its values. Both leave the set of accepted values as it was.
 */
export function azureJsonSchema<T>(schema: z.ZodType<T>): unknown {
  const fix = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(fix);
    if (!node || typeof node !== "object") return node;
    const out = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fix(v)])) as Record<string, unknown>;
    if (Array.isArray(out.anyOf)) {
      const flat = (branches: Record<string, unknown>[]): Record<string, unknown>[] =>
        branches.flatMap((b) => (!("type" in b) && Array.isArray(b.anyOf) && Object.keys(b).every((k) => k === "anyOf" || k === "description") ? flat(b.anyOf as Record<string, unknown>[]) : [b]));
      out.anyOf = flat(out.anyOf as Record<string, unknown>[]).map(typed);
    }
    return out;
  };
  return fix(jsonSchemaOf(schema));
}

/** Models that reject a non-default temperature; it is left out of their requests. */
const NO_TEMPERATURE = /^(gpt-5|o\d)/i;

export type AzureOptions = ClientOptions & {
  apiKey: string | undefined;
  /** `AZURE_FOUNDRY_OPENAI_ENDPOINT`, of the form `https://<name>.openai.azure.com/openai/v1`. */
  endpoint: string | undefined;
  /** Prices that override or extend `AZURE_LIST_PRICES`. */
  prices?: PriceTable;
  /** Renders a PDF's pages to PNGs (tests pass a fake). Default: pdf.js in headless Chrome. */
  rasterizePdf?: (pdf: Uint8Array, maxPages: number) => Promise<Result<Uint8Array[]>>;
};

/** Most PDF pages sent as images in one request: the page-reading batch size (PDF_PAGES_PER_CALL). */
export const AZURE_MAX_PDF_PAGES = 20;

/**
 * Cache-key tag for requests that carry a PDF. Azure's DeepSeek rejects file parts, so PDFs go as page images; the tag
 * keeps those answers apart from any made from a file part, and changes if the rendering does.
 */
const PDF_AS_IMAGES = "azure+pdf-png-v1";

type WirePart = { type: string; file?: { filename: string; file_data: string } };

/** Replaces each PDF file part with "<file>, page k of n:" and that page as a PNG image part, in page order. */
async function pdfPartsToImages(body: Record<string, unknown>, rasterize: NonNullable<AzureOptions["rasterizePdf"]>): Promise<Result<Record<string, unknown>>> {
  const messages = body.messages as { role: string; content: unknown }[];
  let budget = AZURE_MAX_PDF_PAGES;
  const out: { role: string; content: unknown }[] = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) {
      out.push(message);
      continue;
    }
    const parts: unknown[] = [];
    for (const part of message.content as WirePart[]) {
      if (part.type !== "file" || !part.file) {
        parts.push(part);
        continue;
      }
      const { filename, file_data } = part.file;
      const pdf = /^data:application\/pdf;base64,([A-Za-z0-9+/=\s]*)$/.exec(file_data);
      if (!pdf) return err(`${filename}: only PDF files can be sent to the Azure model`, 415);
      if (budget < 1) return err(`${filename}: at most ${AZURE_MAX_PDF_PAGES} PDF pages can be sent in one request`, 413);
      const pages = await rasterize(new Uint8Array(Buffer.from(pdf[1]!, "base64")), budget);
      if (pages.error !== null) return err(`${filename}: ${pages.error}`, pages.status);
      budget -= pages.data.length;
      pages.data.forEach((png, i) => {
        parts.push({ type: "text", text: `${filename}, page ${i + 1} of ${pages.data.length}:` });
        parts.push({ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(png).toString("base64")}` } });
      });
    }
    out.push({ ...message, content: parts });
  }
  return ok({ ...body, messages: out });
}

async function chromeRasterize(pdf: Uint8Array, maxPages: number): Promise<Result<Uint8Array[]>> {
  const { rasterizePdf } = await import("@/lib/extract/rasterize-pdf");
  return rasterizePdf(pdf, maxPages);
}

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
      cacheTag: (request) => (request.user.some((part) => part.type === "file") ? PDF_AS_IMAGES : "azure"),
      prepare: (body) => pdfPartsToImages(body, options.rasterizePdf ?? chromeRasterize),
      pdfPagesPerRequest: AZURE_MAX_PDF_PAGES,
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
            json_schema: { name: request.schema_name, strict: true, schema: azureJsonSchema(request.schema) },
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
