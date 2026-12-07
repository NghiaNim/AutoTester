import { runJob } from "./run-job";
import type { JobOutcome, WorkerEnv } from "./run-job";

/** Claims one job and runs it to the end; null when the queue was empty. */
export async function workOnce(env: WorkerEnv): Promise<JobOutcome | null> {
  const job = await env.queue.claim(env.worker);
  if (!job) return null;
  console.log(`job ${job.id}: ${job.kind} for course ${job.course_id} (attempt ${job.attempts})`);
  const outcome = await runJob(job, env);
  console.log(`job ${job.id}: ${outcome.status}${outcome.error ? `: ${outcome.error}` : ""}`);
  return outcome;
}

/**
 * Runs jobs one at a time until `signal` aborts, waiting `idleMs` when the queue is empty or a claim fails. Before each
 * claim it runs `drain` (the "delete my data" cache removals); a failed drain is logged and tried again next loop.
 */
export async function runWorker(env: WorkerEnv, opts: { idleMs: number; signal: AbortSignal; drain?: () => Promise<unknown> }): Promise<void> {
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      opts.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  while (!opts.signal.aborted) {
    let outcome: JobOutcome | null = null;
    if (opts.drain) {
      try {
        await opts.drain();
      } catch (e) {
        console.error(`worker: delete requests: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    try {
      outcome = await workOnce(env);
    } catch (e) {
      console.error(`worker: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (outcome === null) await wait(opts.idleMs);
  }
}
