import { existsSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MaterialTopicSchema, StyleProfileSchema } from "@/lib/schemas";
import type { StyleProfile } from "@/lib/schemas";
import { attemptProblem } from "@/lib/app/attempt-store";
import { openWorkspace } from "@/lib/study/workspace";
import { Result, err, ok } from "@/lib/utils/result";

export type CourseSummary = { id: string; /** Shown instead of the id when set (hosted courses: the id is a UUID). */ name?: string; prepared: boolean; mocks: number; last_result: { mock: number; total: number; max: number } | null };
export type MockStatus = "ready" | "sitting" | "time_up" | "submitted" | "read" | "graded" | "error";
export type MockSummary = { n: number; status: MockStatus; minutes: number; total_points: number; result: { total: number; max: number } | null; has_key_pdf: boolean; message?: string };
export type CourseOverview = { style: StyleProfile; topics: { id: string; title: string; weight?: number }[]; mocks: MockSummary[] };

/** The folder whose direct subfolders are courses: STUDY_ROOT, else `ex` under the working folder. */
export function studyRoot(env: Record<string, string | undefined>, cwd: string): string {
  const configured = env.STUDY_ROOT?.trim();
  return configured ? path.resolve(cwd, configured) : path.join(cwd, "ex");
}

const BAD_ID = /(^$)|[/\\\0]|\.\.|%2f|%5c|%2e|%00/i;

/** The course folder for a URL id, or null when the id is not a plain folder name directly under the root (also through symlinks). */
export function courseDir(root: string, id: string): string | null {
  if (BAD_ID.test(id) || id.startsWith(".")) return null;
  try {
    const realRoot = realpathSync(root);
    const dir = path.join(realRoot, id);
    const real = realpathSync(dir);
    if (path.dirname(real) !== realRoot || !statSync(real).isDirectory()) return null;
    return path.join(root, id);
  } catch {
    return null;
  }
}

async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
}

const ExamFacts = z.object({ time_limit_minutes: z.number(), total_points: z.number() });
const GradeFacts = z.object({ total_points: z.number(), max_points: z.number() });

async function mockNumbers(studyDir: string): Promise<number[]> {
  let names: string[];
  try {
    names = await readdir(studyDir);
  } catch {
    return [];
  }
  return names
    .map((name) => /^mock-(\d+)$/.exec(name)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)
    .filter((n) => existsSync(path.join(studyDir, `mock-${n}`, "exam.json")))
    .sort((a, b) => a - b);
}

async function gradeResult(mockDir: string): Promise<{ total: number; max: number } | null> {
  const grade = GradeFacts.safeParse(await readJson(path.join(mockDir, "grade.json")));
  return grade.success ? { total: grade.data.total_points, max: grade.data.max_points } : null;
}

export async function listCourses(root: string): Promise<CourseSummary[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: CourseSummary[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const dir = courseDir(root, entry.name);
    if (!dir) continue;
    const ws = openWorkspace(dir);
    const mocks = await mockNumbers(ws.study);
    let last: CourseSummary["last_result"] = null;
    for (const n of [...mocks].reverse()) {
      const result = await gradeResult(ws.mockDir(n));
      if (result) { last = { mock: n, ...result }; break; }
    }
    out.push({ id: entry.name, prepared: existsSync(path.join(ws.study, "style.json")) && existsSync(path.join(ws.study, "materials.json")), mocks: mocks.length, last_result: last });
  }
  return out;
}

/** Photos in uploads/ (the app's own .json records there do not count). */
async function hasPhotos(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).some((name) => !name.startsWith(".") && !name.endsWith(".json") && !name.endsWith(".tmp"));
  } catch {
    return false;
  }
}

export async function mockSummary(mockDir: string, n: number): Promise<MockSummary | null> {
  const bad = (message: string): MockSummary => ({ n, status: "error", minutes: 0, total_points: 0, result: null, has_key_pdf: existsSync(path.join(mockDir, "key.pdf")), message });
  const exam = ExamFacts.safeParse(await readJson(path.join(mockDir, "exam.json")));
  if (!exam.success) return bad("exam.json is unreadable");
  if (existsSync(path.join(mockDir, "grade.json"))) {
    if (!GradeFacts.safeParse(await readJson(path.join(mockDir, "grade.json"))).success) return bad("grade.json is unreadable");
  }
  const problem = await attemptProblem(mockDir);
  if (problem) return bad(problem);
  const result = await gradeResult(mockDir);
  const attempt = (await readJson(path.join(mockDir, "attempt.json"))) as { time_up_at?: string | null } | undefined;
  let status: MockStatus = "ready";
  if (attempt) status = attempt.time_up_at ? "time_up" : "sitting";
  if (await hasPhotos(path.join(mockDir, "uploads"))) status = "submitted";
  if (existsSync(path.join(mockDir, "readings.json"))) status = "read";
  if (result) status = "graded";
  return { n, status, minutes: exam.data.time_limit_minutes, total_points: exam.data.total_points, result, has_key_pdf: existsSync(path.join(mockDir, "key.pdf")) };
}

export async function courseOverview(dir: string): Promise<Result<CourseOverview>> {
  const ws = openWorkspace(dir);
  const style = StyleProfileSchema.safeParse(await readJson(path.join(ws.study, "style.json")));
  const materials = z.object({ topics: z.array(MaterialTopicSchema) }).safeParse(await readJson(path.join(ws.study, "materials.json")));
  if (!style.success || !materials.success) return err("This course is not prepared yet. Run prep first.", 409);
  const mocks: MockSummary[] = [];
  for (const n of await mockNumbers(ws.study)) {
    const summary = await mockSummary(ws.mockDir(n), n);
    if (summary) mocks.push(summary);
  }
  const topics = materials.data.topics.filter((t) => !t.excluded).map((t) => ({ id: t.id, title: t.name, weight: t.weight }));
  return ok({ style: style.data, topics, mocks });
}
