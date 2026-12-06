import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { LlmClient } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline";
import { exam, gradeMock, prep, readMock } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";
import { Result, err } from "@/lib/utils/result";
import type { JobQueue, JobRow } from "./queue";
import { changedOutputs, coursePrefix, mirrorDown } from "./storage";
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
  /** Deps for one job; the model client must refuse paid calls past `budgetUsd` and cache under the user's own folder. */
  makeDeps: (job: { budgetUsd: number; userId: string }) => Result<PipelineDeps>;
  commands?: Partial<Commands>;
  /** How often to heartbeat (default 30 s). */
  heartbeatMs?: number;
  /** How often to send new lines and spend to the job row (default 2 s). */
  flushMs?: number;
  /** Where the per-job temp folders go (default the OS temp folder). */
  tmpRoot?: string;
  /** Smallest budget worth starting a job with (default $0.05). */
  minJobUsd?: number;
};

export type JobOutcome = { status: "done" | "failed" | "lost"; error: string | null };

const n = z.number().int().positive();
const INPUTS = {
  prep: z.strictObject({ redo: z.boolean().optional() }),
  exam: z.strictObject({ questions: z.number().int().min(1).max(200).optional(), minutes: z.number().positive().max(600).optional() }),
  read: z.strictObject({ n }),
  grade: z.strictObject({ n, timing: z.strictObject({ time_used_minutes: z.number().nonnegative().nullable(), minutes_late: z.number().nonnegative() }).optional() }),
} as const;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cents = (usd: number) => Math.floor(usd * 100 + 1e-9) / 100;
const usd = (v: number) => `$${v.toFixed(2)}`;
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

/** A model client that refuses every call once the job is stopped, so a command that lost its job ends at its next call. */
function stoppable(inner: LlmClient, signal: AbortSignal): LlmClient {
  return {
    spend: () => inner.spend(),
    structured: (request) => (signal.aborted ? Promise.resolve(err("The job was stopped: this worker no longer holds it", 499)) : inner.structured(request)),
  };
}

/** The photos folder of a mock in the mirrored course, as readMock and gradeMock take it. */
const uploadsDir = (dir: string, mock: number) => path.join(dir, "study", `mock-${mock}`, "uploads");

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
      return commands.readMock(dir, mock, [photos], io);
    }
    case "grade": {
      const { n: mock, timing } = input as z.infer<typeof INPUTS.grade>;
      const photos = uploadsDir(dir, mock);
      return commands.gradeMock(dir, mock, existsSync(photos) ? [photos] : [], io, timing ?? { time_used_minutes: null, minutes_late: 0 });
    }
  }
}

/**
 * Runs one claimed job end to end: checks its input and the user's spend cap, reserves the budget, mirrors the course
 * into a fresh temp folder, runs the lib/study command while streaming lines and spend and heartbeating, uploads the
 * changed outputs and finishes the row. If a heartbeat (or a line append) reports the job lost, the command is stopped
 * and nothing more is written to the job or to storage. The reservation is always settled to the actual spend.
 */
export async function runJob(job: JobRow, env: WorkerEnv): Promise<JobOutcome> {
  const { queue, worker } = env;
  const fail = async (error: string): Promise<JobOutcome> => {
    // finish_job is false when this worker no longer holds the job (requeued or stopped meanwhile).
    return (await queue.finish(job.id, worker, "failed", error)) ? { status: "failed", error } : { status: "lost", error: null };
  };

  const schema = INPUTS[job.kind];
  if (!schema) return fail(`Unknown job kind "${String(job.kind)}"`);
  const parsed = schema.safeParse(job.input ?? {});
  if (!parsed.success) return fail(`The job's input is not valid: ${z.prettifyError(parsed.error)}`);
  const prefix = coursePrefix(job.user_id, job.course_id);
  if (prefix.error !== null) return fail(prefix.error);

  // Spend: reserve the whole job budget up front (atomic against the cap), then settle it to what was spent.
  const spent = await queue.userSpent(job.user_id);
  const remaining = env.userCapUsd - spent;
  const budget = cents(Math.min(env.jobCapUsd, job.cap_usd ?? Infinity, remaining));
  if (budget < (env.minJobUsd ?? 0.05)) {
    return fail(`Spend cap reached: ${usd(spent)} of your ${usd(env.userCapUsd)} spend cap is used, so this job was not started.`);
  }
  if (!(await queue.reserveSpend(job.user_id, budget, env.userCapUsd))) {
    return fail(`Spend cap reached: other jobs have reserved the rest of your ${usd(env.userCapUsd)} spend cap. Wait for them to finish and try again.`);
  }

  let deps: PipelineDeps | null = null;
  let dir: string | null = null;
  const timers: NodeJS.Timeout[] = [];
  try {
    const made = env.makeDeps({ budgetUsd: budget, userId: job.user_id });
    if (made.error !== null) return await fail(made.error);
    deps = made.data;
    const controller = new AbortController();
    const llm = stoppable(deps.llm, controller.signal);
    const buffer: string[] = [];
    let lost = false;
    let lastSent = -1;
    let flushing: Promise<void> = Promise.resolve();
    const lose = () => {
      lost = true;
      controller.abort();
      timers.forEach(clearInterval);
    };
    const flush = () => {
      flushing = flushing.then(async () => {
        if (lost) return;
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
      if (lost) return;
      try {
        if (!(await queue.heartbeat(job.id, worker))) lose();
      } catch (e) {
        // A transient database error is not a lost job; the stale-job requeue covers a worker that is really gone.
        console.error(`job ${job.id}: heartbeat failed: ${message(e)}`);
      }
    };
    // Heartbeats start before the download, so a slow mirror of a large course is not taken for a dead worker.
    timers.push(setInterval(() => void beat(), env.heartbeatMs ?? 30_000));
    timers.push(setInterval(() => void flush(), env.flushMs ?? 2_000));

    dir = await mkdtemp(path.join(env.tmpRoot ?? tmpdir(), "mts-job-"));
    const course = path.join(dir, "course");
    const mirrored = await mirrorDown(env.files, prefix.data, course).catch((e: unknown) => err<Snapshot>(`The course files could not be fetched: ${message(e)}`, 502));
    if (lost) return { status: "lost", error: null };
    if (mirrored.error !== null) return await fail(mirrored.error);

    const io: StudyIo = { deps: { ...deps, llm }, log: (line) => buffer.push(line) };
    const commands = { ...REAL_COMMANDS, ...env.commands };
    let result: Result<unknown>;
    try {
      result = await dispatch(job, parsed.data, course, io, commands);
    } catch (e) {
      result = err(message(e), 500);
    }
    timers.forEach(clearInterval);
    await flush();
    if (lost) return { status: "lost", error: null };

    // Keep the outputs of a failed run too: they are what a rerun resumes from. Confirm the job is still ours first.
    await beat();
    if (lost) return { status: "lost", error: null };
    try {
      for (const { rel, bytes } of await changedOutputs(course, mirrored.data)) await env.files.upload(prefix.data + rel, bytes);
    } catch (e) {
      return await fail(`The results could not be saved: ${message(e)}`);
    }
    if (result.error !== null) return await fail(result.error);
    return (await queue.finish(job.id, worker, "done", null)) ? { status: "done", error: null } : { status: "lost", error: null };
  } finally {
    timers.forEach(clearInterval);
    const actual = deps ? tidy(deps.llm.spend().total_usd) : 0;
    const delta = tidy(actual - budget);
    if (delta !== 0) await queue.addSpend(job.user_id, delta).catch((e: unknown) => console.error(`job ${job.id}: spend not settled (${delta}): ${message(e)}`));
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
