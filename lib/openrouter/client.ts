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
  /**
   * Tells independent samples of the same request apart in the call cache only (E10's repeat gradings). Never sent to
   * the model, so a cached rerun replays every sample free while `--fresh` resamples them all.
   */
  repeat?: number;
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
  /** Most PDF pages one request may carry, when the service has a limit (Azure sends pages as images). */
  readonly pdfPagesPerRequest?: number;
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

export type WireResponse = {
  choices?: { finish_reason?: string; message?: { content?: string | null } }[];
  usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string };
  /** Some services (Azure's DeepSeek deployments) put the reason here instead of in `error.message`. */
  message?: string;
};

export function wirePart(part: ChatPart) {
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "file") return { type: "file", file: { filename: part.filename, file_data: part.data_url } };
  return { type: "image_url", image_url: { url: part.data_url } };
}

/** Some providers reject `oneOf` in a response schema; `anyOf` means the same for our tagged unions. */
export function jsonSchemaOf<T>(schema: z.ZodType<T>): unknown {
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

export function parseStructured<T>(schema: z.ZodType<T>, content: string): Result<T> {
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

/** What differs between model services. The retry, cache, spend and schema logic around it is shared. */
export type Transport = {
  url: string;
  /** Says what is missing when the service cannot be called (no key, no endpoint). */
  missing: string | null;
  headers: Record<string, string>;
  /** The wire body, and the token limit it carries (named in the "whole token budget" error). */
  body<T>(request: StructuredRequest<T>): { body: Record<string, unknown>; maxTokens: number };
  /** Extra cache-key material, so one service's answers are never replayed as another's. */
  cacheTag?: string | (<T>(request: StructuredRequest<T>) => string);
  /**
   * Turns the body into the one actually sent (e.g. PDF pages rendered to images). Runs only when no cached answer
   * exists, so the cache key comes from the body before it; an error stops the call.
   */
  prepare?(body: Record<string, unknown>): Promise<Result<Record<string, unknown>>>;
  /** See LlmClient.pdfPagesPerRequest. */
  pdfPagesPerRequest?: number;
  /** Refuses a request before any call, e.g. a model with no known price. */
  preflight?<T>(request: StructuredRequest<T>): string | null;
  /** The call's cost, or null when the response does not say (the call is then refused rather than counted as free). */
  cost<T>(data: WireResponse, request: StructuredRequest<T>): number | null;
  /** Rewrites a service error into a readable one. `retryable: false` stops retries. */
  explain?<T>(message: string, status: number, request: StructuredRequest<T>): { error: string; retryable?: boolean } | null;
  /** A body to try next after an error that is not retried as it is (e.g. without temperature), or null to give up. */
  retryBody?(body: Record<string, unknown>, message: string, status: number): Record<string, unknown> | null;
};

export type ClientOptions = Omit<OpenRouterOptions, "apiKey">;

export function createClient(transport: Transport, options: ClientOptions): LlmClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const summary: SpendSummary = { total_usd: 0, calls: 0, cached_calls: 0, by_role: {} };

  function record(role: ModelRole, cost: number, cached: boolean) {
    summary.calls += 1;
    if (cached) summary.cached_calls += 1;
    summary.total_usd += cost;
    summary.by_role[role] = (summary.by_role[role] ?? 0) + cost;
  }

  type CallFailure = { error: string; message: string; status: number; retryAfterMs: number | null; retryable: boolean };
  type CallOutcome = { ok: true; content: string; cost_usd: number } | ({ ok: false } & CallFailure);

  function retryAfterMs(response: Response): number | null {
    const seconds = Number(response.headers.get("retry-after"));
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_WAIT_MS) : null;
  }

  async function callOnce<T>(request: StructuredRequest<T>, body: Record<string, unknown>, maxTokens: number): Promise<CallOutcome> {
    let response: Response;
    try {
      response = await fetchImpl(transport.url, { method: "POST", headers: transport.headers, body: JSON.stringify(body) });
    } catch (e) {
      const message = `Could not reach the model service: ${e instanceof Error ? e.message : String(e)}`;
      return { ok: false, error: message, message, status: 503, retryAfterMs: null, retryable: true };
    }
    const data = (await response.json().catch(() => ({}))) as WireResponse;
    if (!response.ok || data.error) {
      const status = response.status || 502;
      const reason = data.error?.message ?? (typeof data.message === "string" && data.message ? data.message : null) ?? response.statusText;
      const message = [data.error?.code, reason].filter(Boolean).join(": ");
      const explained = transport.explain?.(message, status, request);
      const error = explained?.error ?? `Model service error (${response.status}): ${reason}`;
      const retryable = explained?.retryable ?? (status === 429 || status >= 500);
      return { ok: false, error, message, status, retryAfterMs: retryAfterMs(response), retryable };
    }
    const cost = transport.cost(data, request);
    if (cost === null) {
      const error = "Spend cost unknown — refusing to continue: the model service reported no cost for this call";
      return { ok: false, error, message: error, status: 502, retryAfterMs: null, retryable: false };
    }
    const cost_usd = cost;
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    if (!content) {
      // An empty answer was still paid for (a reasoning model can spend its whole budget thinking).
      record(request.role, cost_usd, false);
      const error =
        choice?.finish_reason === "length"
          ? `The model used its whole token budget (max_tokens ${maxTokens}) before answering`
          : "The model returned an empty answer";
      return { ok: false, error, message: error, status: 502, retryAfterMs: null, retryable: true };
    }
    return { ok: true, content, cost_usd };
  }

  return {
    ...(transport.pdfPagesPerRequest === undefined ? {} : { pdfPagesPerRequest: transport.pdfPagesPerRequest }),
    spend: () => ({ ...summary, by_role: { ...summary.by_role } }),

    async structured<T>(request: StructuredRequest<T>) {
      const cap = options.budgetUsd;
      if (cap !== undefined && (!Number.isFinite(cap) || cap < 0)) return err(`The spend cap must be a number of dollars, zero or more (got ${cap}); refusing to make paid calls`, 500);
      const built = transport.body(request);
      let body = built.body;
      const keyed = { body, prompt_version: request.prompt_version, ...(request.repeat === undefined ? {} : { repeat: request.repeat }) };
      // OpenRouter keeps its original key shape so its existing cache stays valid.
      const tag = typeof transport.cacheTag === "function" ? transport.cacheTag(request) : transport.cacheTag;
      const key = hashRequest(tag ? { provider: tag, ...keyed } : keyed);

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

      if (transport.missing) return err(transport.missing, 500);
      const refused = transport.preflight?.(request);
      if (refused) return err(refused, 400);
      if (transport.prepare) {
        const prepared = await transport.prepare(body);
        if (prepared.error !== null) return err(prepared.error, prepared.status);
        body = prepared.data;
      }

      let last: Result<never> = err("The model call was not attempted", 500);
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        if (options.budgetUsd !== undefined && summary.total_usd >= options.budgetUsd) {
          return err(`Spend cap reached: $${summary.total_usd.toFixed(2)} of $${options.budgetUsd.toFixed(2)}`, 402);
        }
        const call = await callOnce(request, body, built.maxTokens);
        if (!call.ok) {
          last = err(call.error, call.status);
          if (!call.retryable) {
            const next = transport.retryBody?.(body, call.message, call.status);
            if (!next) return last;
            body = next;
            continue;
          }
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

export function createOpenRouterClient(options: OpenRouterOptions): LlmClient {
  return createClient(
    {
      url: OPENROUTER_URL,
      missing: options.apiKey ? null : "OPENROUTER_KEY is not set",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` },
      body: (request) => {
        const body = buildBody(request);
        return { body, maxTokens: body.max_tokens };
      },
      cost: (data) => (typeof data.usage?.cost === "number" && Number.isFinite(data.usage.cost) && data.usage.cost >= 0 ? data.usage.cost : null),
    },
    options,
  );
}
