import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Result, err, ok } from "@/lib/utils/result";

/** The course files in the private `courses` bucket. Names are full object names (`<user>/<course>/<path>`). */
export interface CourseFiles {
  /** Every object name under `prefix`, recursively. */
  list(prefix: string): Promise<string[]>;
  download(name: string): Promise<Uint8Array>;
  /** Writes (or overwrites) one object. */
  upload(name: string, bytes: Uint8Array): Promise<void>;
  /** Removes one object (no error when it is already gone). */
  remove(name: string): Promise<void>;
}

/** The marker the app sets in a course when its files change; prep redoes every output while it exists. */
export const REDO_MARKER = "study/.redo-pending";

/**
 * Which course files a job needs, as a test on names below the course folder. Each job gets only these, so a job never
 * downloads (or can be fed) more than its command reads:
 * - prep: the course's own files (top level, with course.json) and the json files at the top of study/;
 * - exam: course.json, the files at the top of study/, and every mock's exam.json (earlier questions to avoid, and the
 *   next free number) and rounds.json (a failed mock's retry rounds);
 * - read and grade: the json files at the top of study/ and that mock's whole folder (exam, key, photos, readings).
 */
export function jobFiles(kind: "prep" | "exam" | "read" | "grade", mock?: number): (rel: string) => boolean {
  const studyJson = (rel: string) => /^study\/[^/]+\.json$/.test(rel);
  switch (kind) {
    case "prep":
      return (rel) => !rel.includes("/") || studyJson(rel);
    case "exam":
      return (rel) => rel === "course.json" || /^study\/[^/]+$/.test(rel) || /^study\/mock-\d+\/(exam|rounds)\.json$/.test(rel);
    case "read":
    case "grade":
      return (rel) => studyJson(rel) || (mock !== undefined && rel.startsWith(`study/mock-${mock}/`));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Why a path below a course prefix cannot be used: a `..` segment, a leading `/`, a backslash, NUL, or an empty or `.` segment. */
export function safeObjectName(name: string): Result<string> {
  if (name === "") return err("An object has an empty name", 422);
  if (name.split("/").includes("..")) return err(`Object name "${name}" has a ".." segment, so it was refused`, 422);
  if (name.startsWith("/")) return err(`Object name "${name}" starts with "/", so it was refused`, 422);
  if (name.includes("\\")) return err(`Object name "${name}" contains a backslash, so it was refused`, 422);
  if (name.includes("\0")) return err(`Object name "${JSON.stringify(name)}" contains NUL, so it was refused`, 422);
  if (name.split("/").some((s) => s === "" || s === ".")) return err(`Object name "${name}" has an empty or "." segment, so it was refused`, 422);
  return ok(name);
}

/** `<user>/<course>/` for a job, refusing ids that are not UUIDs (so a prefix can never reach another user's folder). */
export function coursePrefix(userId: string, courseId: string): Result<string> {
  if (!UUID.test(userId) || !UUID.test(courseId)) return err("The job's user or course id is not a UUID", 422);
  return ok(`${userId}/${courseId}/`);
}

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** A path inside `dir` for a checked relative name, or null when it would land outside. */
function inside(dir: string, rel: string): string | null {
  const target = path.resolve(dir, ...rel.split("/"));
  const back = path.relative(dir, target);
  return back === "" || back === ".." || back.startsWith(`..${path.sep}`) || path.isAbsolute(back) ? null : target;
}

/** Hash of every mirrored file, by its path below the course folder (always with `/`). */
export type Snapshot = Map<string, string>;

/**
 * Copies the objects under `prefix` that `keep` accepts into `dir` (a fresh, empty folder). All names are checked before
 * anything is downloaded, so one bad name refuses the whole course. Returns the hash of each file as mirrored.
 */
export async function mirrorDown(files: CourseFiles, prefix: string, dir: string, keep: (rel: string) => boolean = () => true): Promise<Result<Snapshot>> {
  const names = await files.list(prefix);
  const rels: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix)) return err(`Storage listed "${name}", which is outside ${prefix}`, 500);
    const rel = name.slice(prefix.length);
    const safe = safeObjectName(rel);
    if (safe.error !== null) return safe;
    if (inside(dir, rel) === null) return err(`Object name "${rel}" would land outside the job folder, so it was refused`, 422);
    if (keep(rel)) rels.push(rel);
  }
  const snapshot: Snapshot = new Map();
  for (const rel of rels) {
    const target = inside(dir, rel)!;
    const bytes = await files.download(prefix + rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
    snapshot.set(rel, sha256(bytes));
  }
  return ok(snapshot);
}

/** Regular files below `dir/sub` (symlinks and other special files are skipped), as `/`-joined paths below `dir`. */
async function walk(dir: string, sub: string): Promise<string[]> {
  const out: string[] = [];
  const abs = path.join(dir, ...sub.split("/"));
  let entries: string[];
  try {
    entries = await readdir(abs);
  } catch {
    return out;
  }
  for (const name of entries) {
    const rel = `${sub}/${name}`;
    const info = await lstat(path.join(abs, name));
    if (info.isDirectory()) out.push(...(await walk(dir, rel)));
    else if (info.isFile()) out.push(rel);
  }
  return out;
}

/**
 * The outputs to upload: files under `study/` (and the top-level `course.json` prep writes) that are new or whose
 * bytes differ from the mirrored copy. Inputs are never uploaded back and nothing remote is ever deleted.
 */
export async function changedOutputs(dir: string, before: Snapshot): Promise<{ rel: string; bytes: Uint8Array }[]> {
  const candidates = await walk(dir, "study");
  const courseJson = path.join(dir, "course.json");
  if (existsSync(courseJson) && (await lstat(courseJson)).isFile()) candidates.push("course.json");
  const out: { rel: string; bytes: Uint8Array }[] = [];
  for (const rel of candidates.sort()) {
    if (safeObjectName(rel).error !== null) continue;
    const bytes = new Uint8Array(await readFile(path.join(dir, ...rel.split("/"))));
    if (before.get(rel) !== sha256(bytes)) out.push({ rel, bytes });
  }
  return out;
}
