import { z } from "zod";
import type { ModelRole } from "@/lib/config/models";
import { Result, err, ok } from "@/lib/utils/result";
import { LlmCache, hashRequest } from "./cache";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_ATTEMPTS = 3;

export type ChatPart =
  | { type: "text"; text: string }
  | { type: "image"; data_url: string }
  | { type: "file"; filename: string; data_url: string };

export type StructuredRequest<T> = {
  role: ModelRole;
  model: string;
  temperature: number;
  system: string;
  user: ChatPart[];
  schema: z.ZodType<T>;
  schema_name: string;
  prompt_version: string;
  max_tokens?: number;
  /**
   * Call the model even when a cached answer exists, and leave the cache as it is: a repeat that measures how much
   * answers vary (E10) must not replace the answer other runs replay. Not part of the request the model sees.
   */
  fresh?: boolean;
};

export type CallMeta = { role: ModelRole; model: string; cost_usd: number; cached: boolean };

export type SpendSummary = {
  total_usd: number;
  calls: number;
  cached_calls: number;
  by_role: Partial<Record<ModelRole, number>>;
};

export interface LlmClient {
  structured<T>(request: StructuredRequest<T>): Promise<Result<{ value: T; meta: CallMeta }>>;
  spend(): SpendSummary;
}

export type OpenRouterOptions = {
  apiKey: string | undefined;
  cache?: LlmCache;
  /** Ignore cached answers and call the model again. Used for sign-off runs. */
  fresh?: boolean;
  /** Refuse further paid calls once this much has been spent through this client. */
  budgetUsd?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

/** Longest wait honored when the service asks to retry later. */
const MAX_RETRY_WAIT_MS = 60_000;

type WireResponse = {
  choices?: { finish_reason?: string; message?: { content?: string | null } }[];
  usage?: { cost?: number };
  error?: { message?: string };
};

function wirePart(part: ChatPart) {
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "file") return { type: "file", file: { filename: part.filename, file_data: part.data_url } };
  return { type: "image_url", image_url: { url: part.data_url } };
}

/** Some providers reject `oneOf` in a response schema; `anyOf` means the same for our tagged unions. */
function jsonSchemaOf<T>(schema: z.ZodType<T>): unknown {
  const rename = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rename);
    if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k === "oneOf" ? "anyOf" : k, rename(v)]));
    return node;
  };
  return rename(z.toJSONSchema(schema));
}

function buildBody<T>(request: StructuredRequest<T>) {
  const hasFile = request.user.some((part) => part.type === "file");
  return {
    model: request.model,
    temperature: request.temperature,
    max_tokens: request.max_tokens ?? 8000,
    messages: [
      { role: "system", content: request.system },
      {
        role: "user",
        content: request.user.map(wirePart),
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: request.schema_name, strict: true, schema: jsonSchemaOf(request.schema) },
    },
    // Gemini reads PDFs natively; without this OpenRouter would extract the text itself.
    ...(hasFile ? { plugins: [{ id: "file-parser", pdf: { engine: "native" } }] } : {}),
    usage: { include: true },
  };
}

function parseStructured<T>(schema: z.ZodType<T>, content: string): Result<T> {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    return err("The model did not return JSON", 502);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return err(`The model's output did not match the schema: ${z.prettifyError(parsed.error)}`, 502);
  return ok(parsed.data);
}

export function createOpenRouterClient(options: OpenRouterOptions): LlmClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const summary: SpendSummary = { total_usd: 0, calls: 0, cached_calls: 0, by_role: {} };

  function record(role: ModelRole, cost: number, cached: boolean) {
    summary.calls += 1;
    if (cached) summary.cached_calls += 1;
    summary.total_usd += cost;
    summary.by_role[role] = (summary.by_role[role] ?? 0) + cost;
  }

  type CallFailure = { error: string; status: number; retryAfterMs: number | null };
  type CallOutcome = { ok: true; content: string; cost_usd: number } | ({ ok: false } & CallFailure);

  function retryAfterMs(response: Response): number | null {
    const seconds = Number(response.headers.get("retry-after"));
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_WAIT_MS) : null;
  }

  async function callOnce(body: { max_tokens: number }): Promise<CallOutcome> {
    let response: Response;
    try {
      response = await fetchImpl(OPENROUTER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify(body),
      });
    } catch (e) {
      return { ok: false, error: `Could not reach the model service: ${e instanceof Error ? e.message : String(e)}`, status: 503, retryAfterMs: null };
    }
    const data = (await response.json().catch(() => ({}))) as WireResponse;
    if (!response.ok || data.error) {
      const error = `Model service error (${response.status}): ${data.error?.message ?? response.statusText}`;
      return { ok: false, error, status: response.status || 502, retryAfterMs: retryAfterMs(response) };
    }
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    if (!content) {
      const error =
        choice?.finish_reason === "length"
          ? `The model used its whole token budget (max_tokens ${body.max_tokens}) before answering`
          : "The model returned an empty answer";
      return { ok: false, error, status: 502, retryAfterMs: null };
    }
    return { ok: true, content, cost_usd: data.usage?.cost ?? 0 };
  }

  return {
    spend: () => ({ ...summary, by_role: { ...summary.by_role } }),

    async structured<T>(request: StructuredRequest<T>) {
      const body = buildBody(request);
      const key = hashRequest({ body, prompt_version: request.prompt_version });

      if (options.cache && !options.fresh && !request.fresh) {
        const hit = await options.cache.get(key);
        if (hit) {
          const parsed = parseStructured(request.schema, hit.content);
          if (parsed.error === null) {
            record(request.role, 0, true);
            return ok({ value: parsed.data, meta: { role: request.role, model: request.model, cost_usd: 0, cached: true } });
          }
        }
      }

      if (!options.apiKey) return err("OPENROUTER_KEY is not set", 500);

      let last: Result<never> = err("The model call was not attempted", 500);
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (options.budgetUsd !== undefined && summary.total_usd >= options.budgetUsd) {
          return err(`Spend cap reached: $${summary.total_usd.toFixed(2)} of $${options.budgetUsd.toFixed(2)}`, 402);
        }
        const call = await callOnce(body);
        if (!call.ok) {
          last = err(call.error, call.status);
          const retryable = call.status === 429 || call.status >= 500;
          if (!retryable) return last;
          if (attempt < MAX_ATTEMPTS) await sleep(call.retryAfterMs ?? 1000 * 4 ** (attempt - 1));
          continue;
        }
        record(request.role, call.cost_usd, false);
        const parsed = parseStructured(request.schema, call.content);
        if (parsed.error !== null) {
          last = err(parsed.error, parsed.status);
          continue;
        }
        if (!request.fresh) await options.cache?.set(key, { content: call.content, cost_usd: call.cost_usd, model: request.model });
        return ok({ value: parsed.data, meta: { role: request.role, model: request.model, cost_usd: call.cost_usd, cached: false } });
      }
      return last;
    },
  };
}
