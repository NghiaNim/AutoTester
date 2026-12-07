import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { createDeps } from "@/lib/config/deps";
import type { PipelineDeps } from "@/lib/pipeline";
import { readSpendCap } from "@/lib/study/args";
import type { StudyIo } from "@/lib/study/commands";
import { APP_RETRY, appWording } from "@/lib/study/app-wording";
import { Result, err, ok } from "@/lib/utils/result";

export type JobKind = "prep" | "exam" | "read" | "grade";
export type JobStatus = "running" | "done" | "failed" | "stopped";

const JobSchema = z.object({
  id: z.string(),
  kind: z.enum(["prep", "exam", "read", "grade"]),
  /** The mock a read or grade job is for; absent for course-wide jobs (and jobs saved before this was recorded). */
  n: z.number().int().positive().optional(),
  status: z.enum(["running", "done", "failed", "stopped"]),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  lines: z.array(z.string()),
  error: z.string().nullable(),
  spent_usd: z.number(),
  cap_usd: z.number().nullable(),
  /** Hosted: the job is still waiting for a worker (shown as running), so its owner may cancel it. */
  queued: z.literal(true).optional(),
});
export type Job = z.infer<typeof JobSchema>;

/** What a job runs on: the deps for its paid calls and the spend cap shown beside them. */
export type JobIo = { deps: PipelineDeps; cap_usd: number };
export type JobOptions = { makeIo?: () => Result<JobIo>; n?: number };

/** Real deps for one job: the spend cap from the environment, a fresh call-cached model client. */
function defaultMakeIo(): Result<JobIo> {
  const root = process.cwd();
  const cap = readSpendCap(root);
  if (cap.error !== null) return err(cap.error, cap.status);
  const created = createDeps(root, { budgetUsd: cap.data });
  if (created.error !== null) return err(`${created.error} Check .env.local (AZURE_FOUNDRY_KEY or OPENROUTER_KEY, and the model settings).`, created.status);
  return ok({ deps: created.data, cap_usd: cap.data });
}

// One registry per process, shared by every route bundle the framework loads: course folder -> its live job id.
const SLOT = "__studyAppJobs";
const slot = globalThis as unknown as Record<string, Map<string, string> | undefined>;
function live(): Map<string, string> {
  return (slot[SLOT] ??= new Map());
}

const jobsDir = (courseDir: string) => path.join(courseDir, "study", "jobs");
const GOOD_ID = /^[A-Za-z0-9-]+$/;

function save(courseDir: string, job: Job): void {
  const dir = jobsDir(courseDir);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${job.id}.json`);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(job, null, 2) + "\n");
  renameSync(tmp, file);
}

function load(course: string, id: string): Job | null {
  const courseDir = path.resolve(course);
  if (!GOOD_ID.test(id)) return null;
  try {
    const parsed = JobSchema.safeParse(JSON.parse(readFileSync(path.join(jobsDir(courseDir), `${id}.json`), "utf8")));
    if (!parsed.success) return null;
    // Marked running but nothing in this process is running it: the server restarted since.
    if (parsed.data.status === "running" && live().get(courseDir) !== id) return { ...parsed.data, status: "stopped" };
    return parsed.data;
  } catch {
    return null;
  }
}

/** Starts a paid job in the background unless one is already running on this course. Returns at once with the job id. */
export function startJob(course: string, kind: JobKind, run: (io: StudyIo) => Promise<Result<unknown>>, opts: JobOptions = {}): Result<{ id: string }> {
  const courseDir = path.resolve(course);
  if (live().has(courseDir)) return err("A job is already running on this course. Wait for it to finish.", 409);
  let made: Result<JobIo>;
  try {
    made = (opts.makeIo ?? defaultMakeIo)();
  } catch (e) {
    return err(`could not start: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  if (made.error !== null) return err(made.error, made.status);
  const { deps, cap_usd } = made.data;
  const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
  const job: Job = { id, kind, ...(opts.n !== undefined ? { n: opts.n } : {}), status: "running", started_at: new Date().toISOString(), finished_at: null, lines: [], error: null, spent_usd: 0, cap_usd };
  const spent = () => {
    try {
      return deps.llm.spend().total_usd;
    } catch {
      return job.spent_usd;
    }
  };
  try {
    save(courseDir, job);
  } catch (e) {
    return err(`Could not save the job: ${e instanceof Error ? e.message : String(e)}`, 500);
  }
  live().set(courseDir, id);
  const persist = () => {
    try {
      save(courseDir, job);
    } catch {
      // A failed progress write must not kill the paid work; the final write is tried again.
    }
  };
  const io: StudyIo = {
    deps,
    log: (line) => {
      job.lines.push(line);
      job.spent_usd = spent();
      persist();
    },
  };
  void (async () => {
    try {
      const result = await run(io);
      if (result.error !== null) {
        job.status = "failed";
        job.error = appWording(result.error);
      } else job.status = "done";
    } catch (e) {
      job.status = "failed";
      job.error = `${kind} stopped unexpectedly: ${e instanceof Error ? e.message : String(e)}. ${APP_RETRY}`;
    }
    job.spent_usd = spent();
    job.finished_at = new Date().toISOString();
    persist();
    live().delete(courseDir);
  })();
  return ok({ id });
}

/** One job's saved state; a running file nothing in this process runs reads as "stopped". */
export function jobStatus(courseDir: string, id: string): Result<Job> {
  const job = load(courseDir, id);
  return job ? ok(job) : err("No such job.", 404);
}

/** The most recently started job on the course (running or finished), or null when there is none. */
export function currentJob(course: string): Job | null {
  const courseDir = path.resolve(course);
  let names: string[];
  try {
    names = readdirSync(jobsDir(courseDir));
  } catch {
    return null;
  }
  const jobs = names
    .filter((n) => n.endsWith(".json"))
    .map((n) => load(courseDir, n.slice(0, -5)))
    .filter((j): j is Job => j !== null)
    .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));
  return jobs[0] ?? null;
}
