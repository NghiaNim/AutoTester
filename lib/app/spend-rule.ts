/**
 * The one rule for whether a paid job may start, shared by the web (which refuses to queue a job that would only fail)
 * and the worker (worker/run-job.ts, which reserves the budget). The model client may have CALL_CONCURRENCY calls in
 * flight when it reaches its budget, each costing up to MAX_CALL_USD, so a job needs that margin plus MIN_JOB_USD.
 */

/** Smallest budget, above the in-flight margin, worth starting a job with. */
export const MIN_JOB_USD = 0.05;
/** Most model calls in flight at once (the pipeline's own concurrency; the worker's client enforces it). */
export const CALL_CONCURRENCY = 4;
/** MAX_CALL_USD when unset: the most one model call can cost. */
export const DEFAULT_MAX_CALL_USD = 0.25;

const tidy = (v: number) => Math.round(v * 1e6) / 1e6;
const cents = (usd: number) => Math.floor(usd * 100 + 1e-9) / 100;

/** What the calls in flight can still cost after the client reaches its budget. */
export function inFlightMargin(maxCallUsd: number, concurrency = CALL_CONCURRENCY): number {
  return tidy(concurrency * maxCallUsd);
}

/** The least budget a job may start with: the in-flight margin plus `minJobUsd`. */
export function minJobBudget(maxCallUsd: number, concurrency = CALL_CONCURRENCY, minJobUsd = MIN_JOB_USD): number {
  return tidy(inFlightMargin(maxCallUsd, concurrency) + minJobUsd);
}

/** A job's budget: the least of the job cap, the row's own cap and what is left of the user's cap, rounded down to cents. */
export function jobBudget(o: { jobCapUsd: number; userCapUsd: number; spentUsd: number; rowCapUsd?: number | null }): number {
  return Math.max(0, cents(Math.min(o.jobCapUsd, o.rowCapUsd ?? Infinity, o.userCapUsd - o.spentUsd)));
}
