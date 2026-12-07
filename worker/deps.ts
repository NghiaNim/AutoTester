import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadModelConfig } from "@/lib/config/models";
import { createFileCache } from "@/lib/openrouter/cache";
import { createLlmClient } from "@/lib/openrouter/provider";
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
  const llm = createLlmClient(env, { cache: createFileCache(path.join(path.resolve(cacheDir), job.userId)), budgetUsd: job.budgetUsd, fetchImpl });
  if (llm.error !== null) return err(llm.error, llm.status);
  return ok({ llm: llm.data, models: models.data });
}

/** Writes and deletes a probe file in the cache folder, so an unwritable volume stops the worker before any paid call. */
export async function probeCacheDir(dir: string): Promise<Result<string>> {
  const probe = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, "ok");
    await unlink(probe);
    return ok(dir);
  } catch (e) {
    return err(
      `CALL_CACHE_DIR (${dir}) is not writable by this process (${e instanceof Error ? e.message : String(e)}). Paid answers could not be cached, so the worker will not start. Give the worker's user ownership of the volume (see docs/hosting.md, "Worker").`,
      500,
    );
  }
}
