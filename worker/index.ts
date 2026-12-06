import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { probeCacheDir, workerDeps } from "./deps";
import { drainDeleteRequests, supabaseDeleteRequests } from "./deletions";
import { runWorker } from "./loop";
import type { WorkerEnv } from "./run-job";
import { serviceClient, supabaseFiles, supabaseQueue } from "./supabase";

/**
 * The always-on job worker: claims queued jobs from Supabase one at a time and runs them with lib/study.
 * Settings come from the host's environment (docs/hosting.md, "Worker"). Start it with `npm run worker`.
 */
/** Longest a shutdown waits for the job in hand to stop and settle its spend. */
const SHUTDOWN_MS = 15_000;

function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return value;
}

async function main(): Promise<void> {
  const db = serviceClient();
  const worker = `${process.env.WORKER_NAME?.trim() || hostname()}-${randomBytes(3).toString("hex")}`;
  const controller = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      // The job in hand stops at once and settles its spend; it is not finished, so claim_job requeues it after 2 minutes.
      console.log(`worker ${worker}: ${sig}, stopping`);
      controller.abort();
      setTimeout(() => {
        console.error(`worker ${worker}: did not stop within ${SHUTDOWN_MS / 1000} s, exiting`);
        process.exit(1);
      }, SHUTDOWN_MS).unref();
    });
  }
  const env: WorkerEnv = {
    queue: supabaseQueue(db),
    files: supabaseFiles(db),
    worker,
    userCapUsd: positive("USER_SPEND_CAP_USD", 5),
    jobCapUsd: positive("JOB_SPEND_CAP_USD", 2),
    dailyCapUsd: positive("GLOBAL_DAILY_CAP_USD", 25),
    makeDeps: (job) => workerDeps(job),
    maxCallUsd: positive("MAX_CALL_USD", 0.25),
    signal: controller.signal,
  };
  // Fail at start-up, not on the first job, when the cache volume or the model settings are missing.
  const check = workerDeps({ budgetUsd: env.jobCapUsd, userId: "00000000-0000-4000-8000-000000000000" });
  if (check.error !== null) throw new Error(check.error);
  const cacheDir = process.env.CALL_CACHE_DIR?.trim() ?? "";
  const probe = await probeCacheDir(cacheDir);
  if (probe.error !== null) throw new Error(probe.error);
  console.log(`worker ${worker}: waiting for jobs (user cap $${env.userCapUsd}, job cap $${env.jobCapUsd}, daily cap for everyone $${env.dailyCapUsd}, max call $${env.maxCallUsd})`);
  const deleteRequests = supabaseDeleteRequests(db);
  await runWorker(env, {
    idleMs: positive("WORKER_IDLE_MS", 3000),
    signal: controller.signal,
    // Users who deleted their data: remove their cached answers (CALL_CACHE_DIR/<user id>) before the next job.
    drain: () => drainDeleteRequests(deleteRequests, cacheDir),
  });
  console.log(`worker ${worker}: stopped`);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`worker: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
