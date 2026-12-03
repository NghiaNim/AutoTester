import type { ModelConfig } from "@/lib/config/models";
import { PROVISIONAL_MODELS } from "@/lib/config/models";
import type { LlmClient, StructuredRequest } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline";
import { err, ok } from "@/lib/utils/result";

/** A reply for one schema: a fixed value, a queue consumed in order (last one repeats), or a function of the request. */
type ReplyFn = (request: StructuredRequest<unknown>) => unknown;
export type FakeReply = ReplyFn | object | string | number | boolean | null;

export type FakeLlm = LlmClient & { requests: StructuredRequest<unknown>[]; textOf(request: StructuredRequest<unknown>): string };

/**
 * Answers `structured` calls by `schema_name`, validating each reply with the request's real schema,
 * so a test cannot hand a stage something the live client would have rejected.
 */
export function fakeLlm(replies: Record<string, FakeReply>): FakeLlm {
  const requests: StructuredRequest<unknown>[] = [];
  const served: Record<string, number> = {};
  return {
    requests,
    textOf: (request) => [request.system, ...request.user.map((p) => (p.type === "text" ? p.text : p.type === "file" ? `[file ${p.filename}]` : "[image]"))].join("\n"),
    spend: () => ({ total_usd: 0, calls: requests.length, cached_calls: 0, by_role: {} }),
    async structured<T>(request: StructuredRequest<T>) {
      requests.push(request as StructuredRequest<unknown>);
      const reply = replies[request.schema_name];
      if (reply === undefined) return err(`fake LLM has no reply for ${request.schema_name}`, 500);
      let value: unknown;
      if (typeof reply === "function") value = (reply as ReplyFn)(request as StructuredRequest<unknown>);
      else if (Array.isArray(reply)) {
        const i = served[request.schema_name] ?? 0;
        served[request.schema_name] = i + 1;
        value = reply[Math.min(i, reply.length - 1)];
      } else value = reply;
      if (value instanceof Error) return err(value.message, 502);
      const parsed = request.schema.safeParse(value);
      if (!parsed.success) return err(`fake reply for ${request.schema_name} does not match its schema: ${parsed.error.message}`, 502);
      return ok({ value: parsed.data, meta: { role: request.role, model: request.model, cost_usd: 0, cached: false } });
    },
  };
}

export function fakeDeps(llm: LlmClient, extra: Partial<PipelineDeps> = {}): PipelineDeps {
  const models: ModelConfig = PROVISIONAL_MODELS;
  return { llm, models, ...extra };
}
