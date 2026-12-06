import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { workerDeps } from "./deps";
import { runWorker } from "./loop";
import type { WorkerEnv } from "./run-job";
import { serviceClient, supabaseFiles, supabaseQueue } from "./supabase";

/**
 * The always-on job worker: claims queued jobs from Supabase one at a time and runs them with lib/study.
 * Settings come from the host's environment (docs/hosting.md, "Worker"). Start it with `npm run worker`.
 */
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
    process.on(sig, () => {
      // A job in hand is not finished: its heartbeats stop with the process and claim_job requeues it after 2 minutes.
      console.log(`worker ${worker}: ${sig}, stopping`);
      controller.abort();
      process.exit(0);
    });
  }
  const env: WorkerEnv = {
    queue: supabaseQueue(db),
    files: supabaseFiles(db),
    worker,
    userCapUsd: positive("USER_SPEND_CAP_USD", 5),
    jobCapUsd: positive("JOB_SPEND_CAP_USD", 2),
    makeDeps: (job) => workerDeps(job),
  };
  // Fail at start-up, not on the first job, when the cache volume or the model settings are missing.
  const check = workerDeps({ budgetUsd: env.jobCapUsd, userId: "00000000-0000-4000-8000-000000000000" });
  if (check.error !== null) throw new Error(check.error);
  console.log(`worker ${worker}: waiting for jobs (user cap $${env.userCapUsd}, job cap $${env.jobCapUsd})`);
  await runWorker(env, { idleMs: positive("WORKER_IDLE_MS", 3000), signal: controller.signal });
}

main().catch((e: unknown) => {
  console.error(`worker: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
