import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { LlmClient } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline";
import { exam, gradeMock, prep, readMock } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";
import { APP_RETRY, appWording } from "@/lib/study/app-wording";
import { CALL_CONCURRENCY, DEFAULT_MAX_CALL_USD, MIN_JOB_USD, inFlightMargin, jobBudget, minJobBudget } from "@/lib/app/spend-rule";
import { Result, err } from "@/lib/utils/result";
import type { JobQueue, JobRow } from "./queue";
import { REDO_MARKER, changedOutputs, coursePrefix, jobFiles, mirrorDown } from "./storage";
import type { Snapshot } from "./storage";
import type { CourseFiles } from "./storage";

type Timing = { time_used_minutes: number | null; minutes_late: number };

/** The lib/study commands a job runs; tests replace them with stand-ins. */
export type Commands = {
  prep: (courseDir: string, io: StudyIo, opts: { redo?: boolean }) => Promise<Result<unknown>>;
  exam: (courseDir: string, io: StudyIo, opts: { questions?: number; minutes?: number }) => Promise<Result<unknown>>;
  readMock: (courseDir: string, n: number, uploads: string[], io: StudyIo) => Promise<Result<unknown>>;
  gradeMock: (courseDir: string, n: number, uploads: string[], io: StudyIo, timing?: Timing) => Promise<Result<unknown>>;
};

const REAL_COMMANDS: Commands = { prep, exam, readMock, gradeMock };

export type WorkerEnv = {
  queue: JobQueue;
  files: CourseFiles;
  /** This worker's name, as given to claim_job. */
  worker: string;
  /** Per-user lifetime cap (USER_SPEND_CAP_USD). */
  userCapUsd: number;
  /** Most one job may spend (JOB_SPEND_CAP_USD); the job row's own cap_usd can lower it. */
  jobCapUsd: number;
  /** Most all users together may reserve or spend in one UTC day (GLOBAL_DAILY_CAP_USD, default $25). */
  dailyCapUsd?: number;
  /** Deps for one job; the model client must refuse paid calls past `budgetUsd` and cache under the user's own folder. */
  makeDeps: (job: { budgetUsd: number; userId: string }) => Result<PipelineDeps>;
  commands?: Partial<Commands>;
  /** How often to heartbeat (default 30 s). */
  heartbeatMs?: number;
  /** How often to send new lines and spend to the job row (default 2 s). */
  flushMs?: number;
  /** Where the per-job temp folders go (default the OS temp folder). */
  tmpRoot?: string;
  /** Smallest model-client budget worth starting a job with (default $0.05). */
  minJobUsd?: number;
  /** Most one model call can cost (MAX_CALL_USD, default $0.25). */
  maxCallUsd?: number;
  /** Most model calls in flight at once (default 4, the pipeline's own concurrency); the client enforces it. */
  callConcurrency?: number;
  /** Aborted when the worker shuts down: the job stops at once, its spend is settled and it is left for the requeue. */
  signal?: AbortSignal;
  /** Wait between tries of the heartbeat that confirms the job before uploading (default 1 s). */
  confirmRetryMs?: number;
  /** Longest wait for the spend settlement (default 5 s). */
  settleTimeoutMs?: number;
};

/** lost: this worker no longer holds the job; interrupted: the worker is shutting down. Neither finishes the job. */
export type JobOutcome = { status: "done" | "failed" | "lost" | "interrupted"; error: string | null };

const n = z.number().int().positive();
const INPUTS = {
  prep: z.strictObject({ redo: z.boolean().optional() }),
  exam: z.strictObject({ questions: z.number().int().min(1).max(200).optional(), minutes: z.number().positive().max(600).optional() }),
  read: z.strictObject({ n }),
  grade: z.strictObject({ n, timing: z.strictObject({ time_used_minutes: z.number().nonnegative().nullable(), minutes_late: z.number().nonnegative() }).optional() }),
} as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const usd = (v: number) => `$${v.toFixed(2)}`;
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

const STOPPED = "The job was stopped: this worker no longer holds it, or is shutting down";

/**
 * The job's model client: at most `limit` calls in flight (so the spend can pass the client's budget by at most
 * `limit` calls), and every call refused once the job is stopped, so a command that lost its job ends at its next call.
 */
function guarded(inner: LlmClient, signal: AbortSignal, limit: number): LlmClient {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = () => (active < limit ? (active++, Promise.resolve()) : new Promise<void>((resolve) => waiting.push(resolve)));
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return {
    ...(inner.pdfPagesPerRequest === undefined ? {} : { pdfPagesPerRequest: inner.pdfPagesPerRequest }),
    spend: () => inner.spend(),
    async structured(request) {
      if (signal.aborted) return err(STOPPED, 499);
      await acquire();
      try {
        return signal.aborted ? err(STOPPED, 499) : await inner.structured(request);
      } finally {
        release();
      }
    },
  };
}

/** The photos folder of a mock in the mirrored course, as readMock and gradeMock take it. */
const uploadsDir = (dir: string, mock: number) => path.join(dir, "study", `mock-${mock}`, "uploads");

/** `uploads/read-set.json`: the photo names a successful read used, sorted (the local app writes the same file). */
async function writeReadSet(photos: string): Promise<void> {
  const files = (await readdir(photos)).filter((name) => !name.startsWith(".") && /\.(jpe?g|png|heic)$/i.test(name)).sort();
  await writeFile(path.join(photos, "read-set.json"), JSON.stringify({ files }, null, 2) + "\n");
}

function dispatch(job: JobRow, input: unknown, dir: string, io: StudyIo, commands: Commands): Promise<Result<unknown>> {
  switch (job.kind) {
    case "prep":
      return commands.prep(dir, io, input as z.infer<typeof INPUTS.prep>);
    case "exam": {
      const { questions, minutes } = input as z.infer<typeof INPUTS.exam>;
      return commands.exam(dir, io, { questions, minutes });
    }
    case "read": {
      const { n: mock } = input as z.infer<typeof INPUTS.read>;
      const photos = uploadsDir(dir, mock);
      if (!existsSync(photos)) return Promise.resolve(err(`mock ${mock} has no uploaded photos yet. Upload the answer pages first.`, 422));
      // Only a read that finished records which photos it read; the app compares it with the photos uploaded now.
      return commands.readMock(dir, mock, [photos], io).then(async (result) => {
        if (result.error === null) await writeReadSet(photos);
        return result;
      });
    }
    case "grade": {
      const { n: mock, timing } = input as z.infer<typeof INPUTS.grade>;
      const photos = uploadsDir(dir, mock);
      return commands.gradeMock(dir, mock, existsSync(photos) ? [photos] : [], io, timing ?? { time_used_minutes: null, minutes_late: 0 });
    }
  }
}

/**
 * Runs one claimed job end to end: checks its input and the user's spend cap, reserves the budget on the job row,
 * mirrors the course into a fresh temp folder, runs the lib/study command while streaming lines and spend and
 * heartbeating, confirms it still holds the job, uploads the changed outputs and finishes the row.
 *
 * Lease: heartbeats run from before the download until the last upload. A heartbeat, append or finish that returns
 * false means another worker may own the job now: the command is stopped and nothing more is written to the job or to
 * storage. Before uploading, the job must be confirmed by a heartbeat that answers true (a throwing heartbeat is
 * retried, never taken as a yes), and each upload checks the lease again.
 *
 * Spend: the reservation is settled to the actual spend on every path that reaches it (done, failed, lost, shutdown);
 * a worker that dies before settling is covered by requeue_stale_jobs, which refunds reserved minus reported spend.
 */
export async function runJob(job: JobRow, env: WorkerEnv): Promise<JobOutcome> {
  const { queue, worker } = env;
  let reserved = false;
  let settled = false;
  const fail = async (raw: string): Promise<JobOutcome> => {
    // The commands' errors end with CLI instructions; the app's user retries with a button.
    const error = appWording(raw);
    // Settle first: finish_job refunds any reservation still on the row from the last reported spend, which can lag.
    await settle();
    // finish_job is false when this worker no longer holds the job (requeued or stopped meanwhile).
    const held = await queue.finish(job.id, worker, "failed", error).catch((e: unknown) => {
      console.error(`job ${job.id}: could not be finished: ${message(e)}`);
      return false;
    });
    return held ? { status: "failed", error } : { status: "lost", error: null };
  };

  if (!Object.hasOwn(INPUTS, job.kind)) return fail(`Unknown job kind "${String(job.kind)}"`);
  const parsed = INPUTS[job.kind].safeParse(job.input ?? {});
  if (!parsed.success) return fail(`The job's input is not valid: ${z.prettifyError(parsed.error)}`);
  const prefix = coursePrefix(job.user_id, job.course_id);
  if (prefix.error !== null) return fail(prefix.error);

  // Spend: reserve the whole budget on the job row (atomic against the cap). The model client gets the reservation
  // minus a margin for the calls that can be in flight when it reaches its budget, so the cap holds.
  // The same rule as the web's (lib/app/spend-rule.ts), so a job the web queued is not refused here for a different reason.
  const concurrency = env.callConcurrency ?? CALL_CONCURRENCY;
  const maxCall = env.maxCallUsd ?? DEFAULT_MAX_CALL_USD;
  const margin = inFlightMargin(maxCall, concurrency);
  const dailyCap = env.dailyCapUsd ?? 25;
  let budget: number;
  try {
    // An invite's cap override (set by the owner on /admin) replaces USER_SPEND_CAP_USD for this user.
    const userCap = (await queue.userCapUsd?.(job.user_id)) ?? env.userCapUsd;
    const spent = await queue.userSpent(job.user_id);
    const remaining = Math.max(0, userCap - spent);
    budget = jobBudget({ jobCapUsd: env.jobCapUsd, rowCapUsd: job.cap_usd, userCapUsd: userCap, spentUsd: spent });
    const need = minJobBudget(maxCall, concurrency, env.minJobUsd ?? MIN_JOB_USD);
    if (budget < need) {
      return await fail(
        `Spend cap reached: ${usd(remaining)} of your ${usd(userCap)} spend cap is left, and a job needs at least ${usd(need)} (model calls running at once can cost up to ${usd(margin)}). This job was not started.`,
      );
    }
    const reservation = await queue.reserveForJob(job.id, worker, budget, userCap, dailyCap);
    if (reservation === "daily_cap") {
      return await fail("The app's daily spending limit for everyone is reached for today, so this job was not started. Try again tomorrow (the limit resets at midnight UTC).");
    }
    if (reservation === "refused") return await fail("This worker no longer holds the job, so its spend could not be reserved. Try again.");
    if (reservation !== "ok") {
      return await fail(`Spend cap reached: other jobs have reserved the rest of your ${usd(userCap)} spend cap. Wait for them to finish and try again.`);
    }
    reserved = true;
  } catch (e) {
    return fail(`The spend cap could not be checked: ${message(e)}. Try again.`);
  }

  let deps: PipelineDeps | null = null;
  let dir: string | null = null;
  const timers: NodeJS.Timeout[] = [];
  const controller = new AbortController();
  const shutdown = env.signal;
  const onShutdown = () => controller.abort();
  shutdown?.addEventListener("abort", onShutdown, { once: true });
  const interrupted = (): JobOutcome | null => (shutdown?.aborted ? { status: "interrupted", error: null } : null);
  try {
    if (shutdown?.aborted) return { status: "interrupted", error: null };
    const made = env.makeDeps({ budgetUsd: tidy(budget - margin), userId: job.user_id });
    if (made.error !== null) return await fail(made.error);
    deps = made.data;

    const llm = guarded(deps.llm, controller.signal, env.callConcurrency ?? 4);
    const buffer: string[] = [];
    let lost = false;
    let lastSent = -1;
    let flushing: Promise<void> = Promise.resolve();
    const lose = () => {
      lost = true;
      controller.abort();
      timers.forEach(clearInterval);
    };
    const stopped = () => lost || controller.signal.aborted;
    const flush = () => {
      flushing = flushing.then(async () => {
        if (stopped()) return;
        const total = tidy(llm.spend().total_usd);
        if (buffer.length === 0 && total === lastSent) return;
        const lines = buffer.splice(0);
        try {
          if (!(await queue.appendLines(job.id, worker, lines, total))) lose();
          else lastSent = total;
        } catch (e) {
          buffer.unshift(...lines);
          console.error(`job ${job.id}: lines not sent, will retry: ${message(e)}`);
        }
      });
      return flushing;
    };
    const beat = async () => {
      if (stopped()) return;
      try {
        if (!(await queue.heartbeat(job.id, worker))) lose();
      } catch (e) {
        // A transient database error is not a lost job; the stale-job requeue covers a worker that is really gone.
        console.error(`job ${job.id}: heartbeat failed: ${message(e)}`);
      }
    };
    /** True only when a heartbeat answers true; a throw is retried, a false or three throws lose the job. */
    const confirm = async (): Promise<boolean> => {
      for (let attempt = 1; attempt <= 3 && !stopped(); attempt++) {
        try {
          if (await queue.heartbeat(job.id, worker)) return true;
          lose();
          return false;
        } catch (e) {
          console.error(`job ${job.id}: confirming heartbeat failed (try ${attempt} of 3): ${message(e)}`);
          if (attempt < 3) await sleep(env.confirmRetryMs ?? 1_000);
        }
      }
      if (!stopped()) lose();
      return false;
    };

    // Heartbeats start before the download, so a slow mirror of a large course is not taken for a dead worker,
    // and run until the last upload.
    timers.push(setInterval(() => void beat(), env.heartbeatMs ?? 30_000));
    timers.push(setInterval(() => void flush(), env.flushMs ?? 2_000));

    dir = await mkdtemp(path.join(env.tmpRoot ?? tmpdir(), "mts-job-"));
    const course = path.join(dir, "course");
    const mock = (parsed.data as { n?: number }).n;
    const mirrored = await mirrorDown(env.files, prefix.data, course, jobFiles(job.kind, mock)).catch((e: unknown) => err<Snapshot>(`The course files could not be fetched: ${message(e)}`, 502));
    if (interrupted()) return interrupted()!;
    if (lost) return { status: "lost", error: null };
    if (mirrored.error !== null) return await fail(mirrored.error);

    const io: StudyIo = { deps: { ...deps, llm }, log: (line) => buffer.push(line) };
    const commands = { ...REAL_COMMANDS, ...env.commands };
    const running = dispatch(job, parsed.data, course, io, commands).catch((e: unknown) => err(message(e), 500));
    // On shutdown, stop waiting for the command (it may be in a long render) so the spend is settled before exit.
    const aborted = new Promise<null>((resolve) => {
      if (shutdown?.aborted) resolve(null);
      shutdown?.addEventListener("abort", () => resolve(null), { once: true });
    });
    const result = await Promise.race([running, aborted]);
    if (result === null || interrupted()) return interrupted()!;
    await flush();
    if (lost) return { status: "lost", error: null };

    // Keep the outputs of a failed run too: they are what a rerun resumes from. Upload only while the lease holds.
    if (!(await confirm())) return interrupted() ?? { status: "lost", error: null };
    try {
      for (const { rel, bytes } of await changedOutputs(course, mirrored.data)) {
        if (stopped()) return interrupted() ?? { status: "lost", error: null };
        await env.files.upload(prefix.data + rel, bytes);
      }
    } catch (e) {
      return await fail(`The results could not be saved: ${message(e)}`);
    }
    if (stopped()) return interrupted() ?? { status: "lost", error: null };
    timers.forEach(clearInterval);
    await flush();
    if (lost) return { status: "lost", error: null };
    // The done path retries a settlement whose answer was lost; finish_job refunds whatever is still reserved anyway.
    await settle(2);
    if (result.error !== null) return await fail(result.error);
    // A prep that finished has rebuilt from the current files: the app's "files changed" marker can go.
    if (job.kind === "prep") {
      try {
        await env.files.remove(prefix.data + REDO_MARKER);
      } catch (e) {
        return await fail(`The course was read, but its "files changed" mark could not be cleared: ${message(e)}. ${APP_RETRY}`);
      }
    }
    const held = await queue.finish(job.id, worker, "done", null).catch(() => false);
    return held ? { status: "done", error: null } : { status: "lost", error: null };
  } finally {
    timers.forEach(clearInterval);
    shutdown?.removeEventListener("abort", onShutdown);
    await settle();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** Settles the reservation to the actual spend, once per job, each try within a short timeout. No-op before a reservation. */
  async function settle(tries = 1): Promise<void> {
    if (settled || !reserved) return;
    settled = true;
    const actual = deps ? tidy(deps.llm.spend().total_usd) : 0;
    for (let attempt = 1; attempt <= tries; attempt++) {
      const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), env.settleTimeoutMs ?? 5_000).unref());
      const outcome = await Promise.race([queue.settleSpend(job.id, worker, actual), timeout]).catch((e: unknown) => `error: ${message(e)}`);
      if (outcome === true) return;
      console.error(`job ${job.id}: spend not settled (${outcome}, try ${attempt} of ${tries}); finish_job or the requeue refunds what is still reserved`);
    }
  }
}
