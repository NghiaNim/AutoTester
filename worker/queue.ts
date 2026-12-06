export type JobKind = "prep" | "exam" | "read" | "grade";

/** The columns of a claimed `jobs` row the worker uses. */
export type JobRow = { id: string; user_id: string; course_id: string; kind: JobKind; input: unknown; cap_usd: number | null; attempts: number };

/**
 * The job queue and spend ledger (supabase/migrations/0001_app.sql, service role only). Every write that names a job
 * also names this worker and returns false when the worker no longer holds the job: the caller must then stop at once.
 */
export interface JobQueue {
  /** claim_job: the oldest queued job, now running for `worker` (stale running jobs are requeued first); null when none. */
  claim(worker: string): Promise<JobRow | null>;
  heartbeat(job: string, worker: string): Promise<boolean>;
  /** append_job_lines: adds lines and sets the job's spent_usd to `spentUsd` (the running total). */
  appendLines(job: string, worker: string, lines: string[], spentUsd: number): Promise<boolean>;
  finish(job: string, worker: string, status: "done" | "failed" | "stopped", error: string | null): Promise<boolean>;
  /** The user's recorded spend so far (spend.total_usd), 0 when none. */
  userSpent(user: string): Promise<number>;
  /** reserve_spend: adds `usd` only if the total stays within `capUsd`. */
  reserveSpend(user: string, usd: number, capUsd: number): Promise<boolean>;
  /** add_spend: adds `usd` (negative to give back part of a reservation). */
  addSpend(user: string, usd: number): Promise<void>;
}
