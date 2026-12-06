export type JobKind = "prep" | "exam" | "read" | "grade";

/** What reserve_spend_for_job answers. */
export type Reservation = "ok" | "user_cap" | "daily_cap" | "refused";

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
  /** The user's invite cap override (invites.cap_usd, supabase/migrations/0002_invites.sql); null when none is set. */
  userCapUsd?(user: string): Promise<number | null>;
  /** The user's recorded spend so far (spend.total_usd), 0 when none. */
  userSpent(user: string): Promise<number>;
  /**
   * reserve_spend_for_job: reserves `usd` of the owner's cap for a job this worker holds (recorded on the job), counted
   * against the global daily cap too. "user_cap" / "daily_cap": past that cap; "refused": the worker does not hold the job.
   */
  reserveForJob(job: string, worker: string, usd: number, capUsd: number, dailyCapUsd: number): Promise<Reservation>;
  /** settle_job_spend: replaces the job's reservation with `actualUsd`, once; false when not held or already settled. */
  settleSpend(job: string, worker: string, actualUsd: number): Promise<boolean>;
}
