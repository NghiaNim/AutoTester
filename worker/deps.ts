import path from "node:path";
import { loadModelConfig } from "@/lib/config/models";
import { createFileCache } from "@/lib/openrouter/cache";
import { createOpenRouterClient } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline";
import { Result, err, ok } from "@/lib/utils/result";

type Env = Record<string, string | undefined>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Deps for one worker job. Paid answers are cached on disk in `CALL_CACHE_DIR` (a persistent volume on the worker host),
 * so a job retried after a crash or redeploy replays what was already paid for. Each user has their own folder
 * (`CALL_CACHE_DIR/<user id>`), so deleting a user's data can delete exactly their cached answers. Unlike `createDeps` this never reads
 * `.env.local`: the worker takes its settings from the host's environment. The client refuses paid calls past `budgetUsd`.
 */
export function workerDeps(job: { budgetUsd: number; userId: string }, env: Env = process.env, fetchImpl?: typeof fetch): Result<PipelineDeps> {
  const cacheDir = env.CALL_CACHE_DIR?.trim();
  if (!cacheDir) return err("CALL_CACHE_DIR is not set: point it at the worker's persistent volume (for example /data/llm-cache).", 500);
  if (!UUID.test(job.userId)) return err("The job's user id is not a UUID, so it cannot name a cache folder", 422);
  const models = loadModelConfig(env);
  if (models.error !== null) return err(models.error, models.status);
  const llm = createOpenRouterClient({ apiKey: env.OPENROUTER_KEY, cache: createFileCache(path.join(path.resolve(cacheDir), job.userId)), budgetUsd: job.budgetUsd, fetchImpl });
  return ok({ llm, models: models.data });
}
