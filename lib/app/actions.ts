import { z } from "zod";
import { readyForMocks } from "@/lib/app/course-page";
import { courseDir, studyRoot } from "@/lib/app/courses";
import { jobStatus, startJob } from "@/lib/app/jobs";
import type { JobOptions } from "@/lib/app/jobs";
import { exam, prep } from "@/lib/study/commands";
import { Result, err, ok } from "@/lib/utils/result";

type Commands = { prep: typeof prep; exam: typeof exam };

/** Where the actions find courses and what they run. Tests inject the commands and a scripted model; the app uses the real ones. */
export type ActionEnv = { root: string; makeIo?: JobOptions["makeIo"]; commands?: Partial<Commands> };

/** The real environment: courses under STUDY_ROOT, the real commands, the real model with the spend cap. */
export function appEnv(): ActionEnv {
  return { root: studyRoot(process.env, process.cwd()) };
}

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string, status: number) => json({ error }, status);

/**
 * Refuses a POST another web site could have made from the owner's browser: a cross-site fetch, an Origin that is not
 * this server, or a body that is not JSON (a cross-site form or text/plain post needs no CORS preflight; JSON does).
 */
function untrustedPost(request: Request): Response | null {
  if (request.headers.get("sec-fetch-site") === "cross-site") return failure("Start paid steps from the app's own page.", 403);
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const host = request.headers.get("host") ?? new URL(request.url).host;
    let from: string | null = null;
    try {
      from = new URL(origin).host;
    } catch {
      from = null;
    }
    if (from !== host) return failure("Start paid steps from the app's own page.", 403);
  }
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return failure("Send the options as JSON.", 415);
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
  const refused = untrustedPost(request);
  if (refused) return refused;
  const dir = courseDir(env.root, course);
  if (!dir) return failure(NO_COURSE, 404);
  const options = await readOptions(request, PrepOptions);
  if (options.error !== null) return failure(options.error, options.status);
  const run = env.commands?.prep ?? prep;
  return started(startJob(dir, "prep", (io) => run(dir, io, { redo: false }), { makeIo: env.makeIo }));
}

/** "Make the next mock" with optional question count and minutes: runs exam as a background job (paid). */
export async function makeMockAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request);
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
