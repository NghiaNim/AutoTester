import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prepProblem } from "@/lib/app/course-files";
import { readyForMocks } from "@/lib/app/course-page";
import { courseDir, studyRoot } from "@/lib/app/courses";
import { LAN_HOST_ENV, knownHost } from "@/lib/app/gate";
import { jobStatus, startJob } from "@/lib/app/jobs";
import type { JobOptions } from "@/lib/app/jobs";
import { exam, prep } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";
import { discoverCourse } from "@/lib/study/course";
import { REDO_MARKER } from "@/lib/study/workspace";
import { Result, err, ok } from "@/lib/utils/result";

type Commands = { prep: typeof prep; exam: typeof exam };

/**
 * Where the actions find courses and what they run. Tests inject the commands and a scripted model; the app uses the real ones.
 * `lanHost`: this computer's network address, the one other host name a request may name besides localhost.
 */
export type ActionEnv = { root: string; lanHost?: string | null; makeIo?: JobOptions["makeIo"]; commands?: Partial<Commands> };

/** The real environment: courses under STUDY_ROOT, the real commands, the real model with the spend cap. */
export function appEnv(): ActionEnv {
  return { root: studyRoot(process.env, process.cwd()), lanHost: process.env[LAN_HOST_ENV] || null };
}

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string, status: number) => json({ error }, status);

/**
 * Refuses a POST another web site could have made from the owner's browser: a Host that is not this computer, a cross-site
 * fetch, an Origin that is not this server, or a body that is not JSON (a cross-site form or text/plain post needs no CORS preflight; JSON does).
 */
export function untrustedPost(request: Request, env: ActionEnv): Response | null {
  const foreign = foreignPost(request, env);
  if (foreign) return foreign;
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return failure("Send the options as JSON.", 415);
  return null;
}

/** The header the app's own upload code sends. An HTML form cannot set it, and a cross-site fetch that sets it needs a CORS preflight, which this server never grants. */
export const UPLOAD_HEADER = "x-study-upload";

/**
 * Like untrustedPost, for a photo upload: multipart instead of JSON. A multipart form needs no preflight, so the request
 * must also carry UPLOAD_HEADER, which only the app's own page sends.
 */
export function untrustedUpload(request: Request, env: ActionEnv): Response | null {
  const foreign = foreignPost(request, env);
  if (foreign) return foreign;
  if (request.headers.get(UPLOAD_HEADER) !== "1") return failure("Upload photos from the app's own page.", 403);
  if (!/^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "")) return failure("Send the photo as a file upload.", 415);
  return null;
}

/** A Host that is not this computer, a cross-site fetch, or an Origin that is not this server. */
export function foreignPost(request: Request, env: ActionEnv): Response | null {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  // A page whose name was re-pointed at this computer (DNS rebinding) is same-origin to the browser; its Host header gives it away.
  if (!knownHost(host, env.lanHost ?? null)) return failure("Open the app at the address it printed when it started.", 403);
  if (request.headers.get("sec-fetch-site") === "cross-site") return failure("Start paid steps from the app's own page.", 403);
  const origin = request.headers.get("origin");
  if (origin !== null) {
    let from: string | null = null;
    try {
      from = new URL(origin).host;
    } catch {
      from = null;
    }
    if (from !== host) return failure("Start paid steps from the app's own page.", 403);
  }
  return null;
}

async function readOptions<T>(request: Request, schema: z.ZodType<T>): Promise<Result<T>> {
  const text = await request.text();
  let raw: unknown = {};
  if (text.trim() !== "") {
    try {
      raw = JSON.parse(text);
    } catch {
      return err("The options are not valid JSON.", 400);
    }
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return ok(parsed.data);
  return err(`Bad options: ${parsed.error.issues.map((i) => `${i.path.join(".") || "options"}: ${i.message}`).join("; ")}`, 400);
}

function started(result: Result<{ id: string }>): Response {
  return result.error === null ? json({ id: result.data.id }, 202) : failure(result.error, result.status);
}

const NO_COURSE = "No such course.";
const PrepOptions = z.object({}).strict();
const MockOptions = z.object({ questions: z.number().int().positive().optional(), minutes: z.number().int().positive().optional() }).strict();

/** "Read my course": runs prep as a background job (paid). Returns `{ id }` (202) or `{ error }`. */
export async function prepAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const dir = courseDir(env.root, course);
  if (!dir) return failure(NO_COURSE, 404);
  const options = await readOptions(request, PrepOptions);
  if (options.error !== null) return failure(options.error, options.status);
  // Without a course.json, prep discovers the files by name; refuse before the paid job when it would find too few.
  // It redoes every output on a new course (no course.json) and while study/.redo-pending is there: the files changed
  // since the last prep that finished, so outputs a partial earlier run left may come from other files.
  const marker = path.join(dir, ...REDO_MARKER.split("/"));
  const hasCourseJson = existsSync(path.join(dir, "course.json"));
  const redo = !hasCourseJson || existsSync(marker);
  if (!hasCourseJson) {
    const found = await discoverCourse(dir);
    const problem = prepProblem([...found.samples, ...found.materials]);
    if (problem) return failure(problem, 422);
  }
  const run = env.commands?.prep ?? prep;
  // Only a prep that finished has rebuilt from the current files: then the marker goes.
  const runAndClear = async (io: StudyIo) => {
    const result = await run(dir, io, { redo });
    if (result.error === null) await rm(marker, { force: true });
    return result;
  };
  return started(startJob(dir, "prep", runAndClear, { makeIo: env.makeIo }));
}

/** "Make the next mock" with optional question count and minutes: runs exam as a background job (paid). */
export async function makeMockAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const dir = courseDir(env.root, course);
  if (!dir) return failure(NO_COURSE, 404);
  const options = await readOptions(request, MockOptions);
  if (options.error !== null) return failure(options.error, options.status);
  if (!(await readyForMocks(dir))) return failure("This course has not been read yet. Press “Read my course” first.", 409);
  const run = env.commands?.exam ?? exam;
  return started(startJob(dir, "exam", (io) => run(dir, io, options.data), { makeIo: env.makeIo }));
}

/** One job's progress, for the page's job panel to poll. */
export function jobAction(course: string, id: string, env: ActionEnv): Response {
  const dir = courseDir(env.root, course);
  if (!dir) return failure(NO_COURSE, 404);
  const job = jobStatus(dir, id);
  return job.error === null ? json(job.data, 200) : failure(job.error, job.status);
}
