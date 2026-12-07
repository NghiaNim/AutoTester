import path from "node:path";
import { appEnv, foreignPost } from "@/lib/app/actions";
import { studyMode } from "@/lib/app/store/types";
import { createDeps } from "@/lib/config/deps";
import { openLearnStore } from "@/lib/learn/store";
import type { LearnStore } from "@/lib/learn/store";
import type { PipelineDeps } from "@/lib/pipeline/types";
import type { Result } from "@/lib/utils/result";

/** Default spend cap for one background job (organizing or writing a quiz), in US dollars. */
const DEFAULT_BUDGET_USD = 5;

/** The learner's library: `LEARN_DIR`, or `learn-data/` in the app folder. */
export function learnStore(): LearnStore {
  return openLearnStore(process.env.LEARN_DIR?.trim() || path.join(process.cwd(), "learn-data"));
}

/** Model client for one job, with its own spend cap (`LEARN_BUDGET_USD`). */
export function learnDeps(): Result<PipelineDeps> {
  const cap = Number(process.env.LEARN_BUDGET_USD);
  return createDeps(process.cwd(), { budgetUsd: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_BUDGET_USD });
}

/** A Result as a JSON response: the data, or `{ error }` with its status. */
export function respond<T>(result: Result<T>, okStatus = 200): Response {
  return result.error === null ? Response.json(result.data, { status: okStatus }) : Response.json({ error: result.error }, { status: result.status });
}

/**
 * Every learn route calls this first. Hosted (or a mode setting that does not parse): 404, as the proxy also answers,
 * since this screen has no accounts. Locally, a POST or DELETE must come from the app's own page on this computer.
 */
export function learnGuard(request: Request): Response | null {
  const mode = studyMode(process.env);
  if (mode.error !== null || mode.data !== "local") return Response.json({ error: "Not found" }, { status: 404 });
  if (request.method === "GET" || request.method === "HEAD") return null;
  return foreignPost(request, appEnv());
}
