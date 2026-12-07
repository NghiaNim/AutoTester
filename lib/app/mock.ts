import { existsSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { untrustedPost } from "@/lib/app/actions";
import type { ActionEnv } from "@/lib/app/actions";
import { FileAttemptStore } from "@/lib/app/attempt-store";
import { courseDir, mockSummary } from "@/lib/app/courses";
import type { MockSummary } from "@/lib/app/courses";
import { sheet } from "@/lib/study/commands";
import { openWorkspace } from "@/lib/study/workspace";
import type { Attempt } from "@/lib/timer/store";
import { markTimeUp, remainingMs, startAttempt } from "@/lib/timer/timer";

/** The mock screens' environment: the actions' one, plus a clock tests can move and the score-sheet maker (it uses Chrome, never a model). */
export type MockEnv = ActionEnv & { now?: () => Date; sheet?: typeof sheet };

const nowOf = (env: Pick<MockEnv, "now">) => (env.now ? env.now() : new Date());
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string, status: number) => json({ error }, status);
const NO_MOCK = "No such mock.";

/** A mock number from a URL: a positive integer written plainly ("1", "12"), else null. */
export function mockNumberFromParam(raw: string): number | null {
  if (!/^[1-9]\d{0,5}$/.test(raw)) return null;
  return Number(raw);
}

/** The mock folder for a course id and a raw mock number, or null unless both are valid and the folder is a real one directly in `study/`. */
export function mockFolder(root: string, course: string, rawN: string): { courseDir: string; dir: string; n: number } | null {
  const n = mockNumberFromParam(rawN);
  if (n === null) return null;
  const cdir = courseDir(root, course);
  if (!cdir) return null;
  const ws = openWorkspace(cdir);
  const dir = ws.mockDir(n);
  try {
    const real = realpathSync(dir);
    // A symlinked mock folder pointing elsewhere is refused.
    if (path.dirname(real) !== realpathSync(ws.study) || !statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }
  return { courseDir: cdir, dir, n };
}

const ExamFacts = z.object({ id: z.string().min(1), title: z.string().optional(), time_limit_minutes: z.number().positive() });

async function examFacts(mockDir: string): Promise<z.infer<typeof ExamFacts> | null> {
  try {
    const parsed = ExamFacts.safeParse(JSON.parse(await readFile(path.join(mockDir, "exam.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const graded = (mockDir: string) => existsSync(path.join(mockDir, "grade.json"));

export type MockPage = {
  course: string;
  /** The course name to show, when it differs from the id (hosted). */
  course_name?: string;
  n: number;
  title: string | null;
  summary: MockSummary;
  attempt: Attempt | null;
  /** The key PDF and report links: only once the mock is graded and the file exists. */
  key: boolean;
  report: boolean;
  /** Offer the free score sheet: the local app makes it on request; hosted, no job makes it, so the link is hidden. */
  score_sheet: boolean;
};

/** Everything the mock and sit screens show; null when the course or mock is not there. */
export async function mockPage(root: string, course: string, rawN: string): Promise<MockPage | null> {
  const found = mockFolder(root, course, rawN);
  if (!found) return null;
  const summary = await mockSummary(found.dir, found.n);
  if (!summary) return null;
  let attempt: Attempt | null = null;
  try {
    attempt = await new FileAttemptStore(found.dir).get(path.basename(found.dir));
  } catch {
    attempt = null; // the summary already says attempt.json is unreadable
  }
  const isGraded = graded(found.dir);
  return {
    course,
    n: found.n,
    title: (await examFacts(found.dir))?.title ?? null,
    summary,
    attempt,
    key: isGraded && existsSync(path.join(found.dir, "key.pdf")),
    report: isGraded && existsSync(path.join(found.dir, "report.html")),
    score_sheet: true,
  };
}

const StartOptions = z.object({ factor: z.union([z.literal(1), z.literal(1.25), z.literal(1.5), z.literal(2)]).optional() }).strict();
const NoOptions = z.object({}).strict();

async function readBody<T>(request: Request, schema: z.ZodType<T>): Promise<{ data: T } | { error: string }> {
  const text = await request.text();
  let raw: unknown = {};
  if (text.trim() !== "") {
    try {
      raw = JSON.parse(text);
    } catch {
      return { error: "The options are not valid JSON." };
    }
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : { error: `Bad options: ${parsed.error.issues.map((i) => `${i.path.join(".") || "options"}: ${i.message}`).join("; ")}` };
}

/**
 * Start (free): creates the mock's attempt with the deadline set by the server, minutes from exam.json × the extra-time factor.
 * Pressing it again returns the attempt already there: the clock never restarts. Returns `{ attempt, server_time }`.
 */
export async function startAction(request: Request, course: string, rawN: string, env: MockEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const options = await readBody(request, StartOptions);
  if ("error" in options) return failure(options.error, 400);
  const exam = await examFacts(found.dir);
  if (!exam) return failure("This mock's exam.json is unreadable, so its time limit is unknown.", 409);
  const now = nowOf(env);
  try {
    const attempt = await startAttempt(new FileAttemptStore(found.dir), now, exam.id, exam.time_limit_minutes, options.data.factor ?? 1);
    return json({ attempt, server_time: now.toISOString() }, 200);
  } catch (e) {
    return failure(e instanceof Error ? e.message : String(e), 409);
  }
}

/**
 * Time's up, sent by the sit screen at zero (from any number of devices). The first call after the deadline marks it;
 * every call gets `{ marked, time_up_at }` with `marked` true for exactly one. Before the deadline: 409 with the time left.
 */
export async function timeUpAction(request: Request, course: string, rawN: string, env: MockEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const options = await readBody(request, NoOptions);
  if ("error" in options) return failure(options.error, 400);
  const store = new FileAttemptStore(found.dir);
  const id = path.basename(found.dir);
  const now = nowOf(env);
  try {
    const attempt = await store.get(id);
    if (!attempt) return failure("This mock has not been started.", 404);
    const left = remainingMs(attempt, now);
    if (left > 0) return json({ error: "Time is not up yet.", remaining_ms: left }, 409);
    const marked = await markTimeUp(store, id, now);
    const after = await store.get(id);
    return json({ marked, time_up_at: after?.time_up_at ?? null }, 200);
  } catch (e) {
    return failure(e instanceof Error ? e.message : String(e), 409);
  }
}

/** The server's clock, for the sit screen's offset estimate. */
export function timeAction(env: Pick<MockEnv, "now"> = {}): Response {
  return json({ now: nowOf(env).toISOString() }, 200);
}

/** The only files served from a mock folder. `graded`: hidden (404) until grade.json exists, so the key stays out of sight while sitting. */
export const MOCK_FILES: Record<string, { type: string; graded: boolean }> = {
  "exam.pdf": { type: "application/pdf", graded: false },
  "score-sheet.pdf": { type: "application/pdf", graded: false },
  "key.pdf": { type: "application/pdf", graded: true },
  "report.html": { type: "text/html; charset=utf-8", graded: true },
};

type SheetResult = Awaited<ReturnType<typeof sheet>>;
const sheetRuns = new Map<string, Promise<SheetResult>>();

/** One score-sheet run per file at a time: concurrent first requests share it, so Chrome is launched once. */
function makeSheetOnce(file: string, run: () => Promise<SheetResult>): Promise<SheetResult> {
  const running = sheetRuns.get(file);
  if (running) return running;
  const started = run().finally(() => sheetRuns.delete(file));
  sheetRuns.set(file, started);
  return started;
}

/** Serves one allowlisted file of a mock. The score sheet is made (free, no model) on first request. */
export async function mockFileAction(course: string, rawN: string, name: string, env: MockEnv): Promise<Response> {
  const rule = Object.hasOwn(MOCK_FILES, name) ? MOCK_FILES[name] : undefined;
  if (!rule) return failure("No such file.", 404);
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  if (rule.graded && !graded(found.dir)) return failure("The key is shown once the mock has been graded.", 404);
  const file = path.join(found.dir, name);
  if (name === "score-sheet.pdf" && !existsSync(file)) {
    const made = await makeSheetOnce(file, () => (env.sheet ?? sheet)(found.courseDir, found.n, { log: () => undefined }));
    if (made.error !== null) return failure(made.error, made.status);
  }
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return failure("No such file.", 404);
  }
  return mockFileResponse(bytes, name, found.n);
}

/** One allowlisted mock file as served (name must be a MOCK_FILES key). Shared with the hosted store. */
export function mockFileResponse(bytes: Uint8Array, name: string, n: number): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "content-type": MOCK_FILES[name].type,
      "cache-control": "no-store",
      "content-disposition": `inline; filename="mock-${n}-${name}"`,
      // The report is our own HTML; keep it from running scripts or reaching out.
      ...(name === "report.html" ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox; frame-ancestors 'self'" } : {}),
    },
  });
}
