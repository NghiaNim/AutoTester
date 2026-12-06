import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { UPLOAD_HEADER, foreignPost, untrustedPost } from "@/lib/app/actions";
import type { ActionEnv } from "@/lib/app/actions";
import { readyForMocks } from "@/lib/app/course-page";
import { courseDir } from "@/lib/app/courses";
import { currentJob } from "@/lib/app/jobs";
import { decodeProblem, readJsonBody } from "@/lib/app/submit";
import { CourseSchema, STUDY_DIR, classify, discoverCourse } from "@/lib/study/course";
import type { Course } from "@/lib/study/course";
import { REDO_MARKER } from "@/lib/study/workspace";

/**
 * A new course from the browser, in both modes: its name, the files added to it (past exams and lecture files) and their
 * removal, renaming and deleting it. The checks and names here are shared; the local actions are at the bottom, the
 * hosted ones live in store/supabase.ts.
 *
 * Every added file gets a server-made name. The user marks each file as a past exam or lecture material, and the name
 * says so (`exam-…` / `lecture-…`), because prep tells them apart by name: a file whose name has exam, midterm, final,
 * quiz, test or practice is a past exam. The original name survives only as a sanitised suffix.
 */

export const FILE_LIMIT_BYTES = 50 * 1024 * 1024;
export const COURSE_LIMIT_BYTES = 300 * 1024 * 1024;
export const CONFIRM_DELETE = "delete";
export const TRASH_DIR = ".trash";

export type FileKind = "exam" | "lecture";
export type CourseFileType = "pdf" | "docx" | "pptx" | "png" | "jpg";
export const COURSE_MIME: Record<CourseFileType, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpg: "image/jpeg",
};

/** One file in a course, as the course page lists it. `unused`: course.json does not list it, or prep ignores its type. */
export type CourseFile = { name: string; kind: FileKind | "unused"; size: number };
export type CourseFilesView = {
  files: CourseFile[];
  /** Files can be added and removed until the course has been read, and not while a job runs on it. */
  editable: boolean;
  /** Why files cannot be changed now, when `editable` is false. */
  locked: string | null;
  total_bytes: number;
  limits: { file_bytes: number; course_bytes: number };
};

export const SAMPLE_RULE = "a file whose name has exam, midterm, final, quiz, test or practice";
export const NEEDS_FILES = `Add at least one past exam (mark it “past exam” when you add it, or use ${SAMPLE_RULE}) and one lecture file before reading the course.`;
export const TOO_MANY_PHOTO_EXAMS = "More than one past exam is a photo. Combine each exam's pages into one PDF (one file per exam), then add that instead.";
export const READ_ALREADY = "This course has been read, so its files can no longer be changed here.";
export const JOB_RUNNING = "A job is running on this course. Wait for it to finish.";
export const TYPES = "Add a PDF, Word (.docx), PowerPoint (.pptx), PNG or JPEG file.";
export const FILE_TOO_BIG = `That file is over ${FILE_LIMIT_BYTES / 1024 / 1024} MB. Add a smaller file.`;
export const COURSE_FULL = `This course would go over ${COURSE_LIMIT_BYTES / 1024 / 1024} MB of files. Remove a file first, or add a smaller one.`;

const SAMPLE_WORDS = new Set(["exam", "midterm", "final", "quiz", "test", "practice"]);
const SUFFIX_MAX = 50;
const COURSE_NAME_MAX = 80;

/** Words of a name: lower case ASCII letters and digits, accents dropped. */
function words(raw: string): string[] {
  return raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** A local course folder name from what the user typed: `[a-z0-9-_]` only; null when nothing usable is left. */
export function courseFolderName(raw: string): string | null {
  const name = raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 60)
    .replace(/[-_]+$/g, "");
  return name === "" ? null : name;
}

/** A hosted course's display name: trimmed, 1–80 characters, no control characters. */
export function displayName(raw: unknown): { name: string } | { error: string } {
  if (typeof raw !== "string") return { error: "Give the course a name." };
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (name === "") return { error: "Give the course a name." };
  if (name.length > COURSE_NAME_MAX) return { error: `Keep the course name under ${COURSE_NAME_MAX} characters.` };
  return { name };
}

/** Why an uploaded file's own name is refused: a path, `..`, or a NUL. Null when it is a plain name. */
export function originalNameProblem(name: string): string | null {
  if (name.includes("\0") || name.includes("/") || name.includes("\\") || name.includes("..")) return "That file name is not allowed. Rename the file and add it again.";
  return null;
}

/**
 * The server-made name for an added file: `exam-` or `lecture-`, the original name's words, `-<n>` for the n-th try
 * (n > 1), then the type. A lecture file loses any past-exam word from its own name, so prep never takes it for an exam.
 */
export function serverFileName(kind: FileKind, original: string, type: CourseFileType, n: number): string {
  const base = original.replace(/\.[^.]*$/, "");
  let parts = words(base);
  if (kind === "lecture") parts = parts.filter((w) => !SAMPLE_WORDS.has(w));
  let suffix = parts.join("-").slice(0, SUFFIX_MAX).replace(/-+$/, "");
  if (suffix === "") suffix = "file";
  const name = `${kind}-${suffix}${n > 1 ? `-${n}` : ""}.${type}`;
  const expected = kind === "exam" ? "sample" : "material";
  if (classify(name) !== expected) throw new Error(`The server-made name ${name} would not read as ${kind}.`);
  return name;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));

const ZIP_WINDOW = 64 * 1024;

/**
 * A Word or PowerPoint file is a zip whose entry names (stored as plain text) start with word/ or ppt/. Only the zip's
 * head (the first local entries) and tail (the central directory) are scanned, never the whole file.
 */
function officeType(b: Uint8Array): "docx" | "pptx" | null {
  const latin1 = (from: number, to: number) => Buffer.from(b.buffer, b.byteOffset + from, to - from).toString("latin1");
  const text = latin1(0, Math.min(b.length, ZIP_WINDOW)) + "\n" + latin1(Math.max(0, b.length - ZIP_WINDOW), b.length);
  const word = text.includes("word/");
  const ppt = text.includes("ppt/");
  if (word === ppt) return null;
  return word ? "docx" : "pptx";
}

/** The type a file name declares, before any byte is seen (the signed-upload step); null for one prep cannot read. */
export function declaredCourseType(name: string): CourseFileType | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext === "jpeg") return "jpg";
  return ext === "pdf" || ext === "docx" || ext === "pptx" || ext === "png" || ext === "jpg" ? ext : null;
}

/** The file's type from its bytes (never from its name); null for anything prep cannot read. */
export function sniffCourseFile(b: Uint8Array): CourseFileType | null {
  if (b.length >= 5 && ascii(b, 0, 5) === "%PDF-") return "pdf";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return officeType(b);
  return null;
}

export const KindSchema = z.enum(["exam", "lecture"]);
export const NameOptions = z.object({ name: z.string().max(1000) }).strict();
export const RemoveFileOptions = z.object({ name: z.string().max(1000) }).strict();
export const DeleteOptions = z.object({ confirm: z.string().max(100).optional() }).strict();

export const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const failure = (error: string, status: number) => json({ error }, status);

/** After the cross-site check: the app's own upload header and a multipart body (an HTML form cannot set the header). */
export function uploadShape(request: Request): Response | null {
  if (request.headers.get(UPLOAD_HEADER) !== "1") return failure("Add files from the app's own page.", 403);
  if (!/^multipart\/form-data\b/i.test(request.headers.get("content-type") ?? "")) return failure("Send the file as a file upload.", 415);
  return null;
}

export type CheckedUpload = { bytes: Uint8Array; type: CourseFileType; kind: FileKind; original: string };

/**
 * Reads and checks one added file: declared size, the form, the kind, the original name, the size, the type from the
 * bytes, and (for a picture) that it opens. `room`: how many bytes the course can still take.
 */
export async function readUpload(request: Request, room: number): Promise<CheckedUpload | Response> {
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared.trim())) return failure("Send the file with its size (content-length).", 411);
  if (Number(declared) > FILE_LIMIT_BYTES + 1024 * 1024) return failure(FILE_TOO_BIG, 413);
  if (Number(declared) > room + 1024 * 1024) return failure(COURSE_FULL, 413);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure("The upload could not be read. Try again.", 400);
  }
  const kind = KindSchema.safeParse(form.get("kind"));
  if (!kind.success) return failure("Say whether the file is a past exam or lecture material.", 400);
  const file = form.get("file");
  if (file === null || typeof file === "string") return failure("No file was sent.", 400);
  const problem = originalNameProblem(file.name);
  if (problem) return failure(problem, 400);
  if (file.size === 0) return failure("That file is empty.", 400);
  if (file.size > FILE_LIMIT_BYTES) return failure(FILE_TOO_BIG, 413);
  if (file.size > room) return failure(COURSE_FULL, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = await checkCourseBytes(bytes);
  if (type instanceof Response) return type;
  return { bytes, type, kind: kind.data, original: file.name };
}

/** The type of a file's bytes, checked as prep needs it (a picture must also open); else the response that refuses it. */
export async function checkCourseBytes(bytes: Uint8Array): Promise<CourseFileType | Response> {
  if (bytes.length === 0) return failure("That file is empty.", 400);
  const type = sniffCourseFile(bytes);
  if (!type) return failure(TYPES, 415);
  if (type === "png" || type === "jpg") {
    const bad = await decodeProblem(bytes, type);
    if (bad) return failure(bad.replace(/photo/g, "picture"), 415);
  }
  return type;
}

/** Why prep would refuse these course files (names below the course folder), before any paid call; null when it can start. */
export function prepProblem(names: string[]): string | null {
  const samples = names.filter((n) => classify(n) === "sample");
  const materials = names.filter((n) => classify(n) === "material");
  if (samples.length === 0 || materials.length === 0) return NEEDS_FILES;
  if (samples.filter((n) => /\.(png|jpe?g)$/i.test(n)).length > 1) return TOO_MANY_PHOTO_EXAMS;
  return null;
}

/** A course's files with their kind: from course.json when it is there and valid, else by name as prep would discover them. */
export function kindsOf(files: { name: string; size: number }[], course: Course | null): CourseFile[] {
  const samples = new Set(course?.samples ?? []);
  const materials = new Set(course?.materials ?? []);
  return files.map((f) => {
    let kind: CourseFile["kind"];
    if (course) kind = samples.has(f.name) ? "exam" : materials.has(f.name) ? "lecture" : "unused";
    else kind = classify(f.name) === "sample" ? "exam" : classify(f.name) === "material" ? "lecture" : "unused";
    return { name: f.name, kind, size: f.size };
  });
}

export const sameCourse = (a: Course, b: Course) =>
  a.name === b.name && JSON.stringify(a.samples) === JSON.stringify(b.samples) && JSON.stringify(a.materials) === JSON.stringify(b.materials);

// ---------- local mode: folders under STUDY_ROOT ----------

/** The course's own files (not hidden, not course.json, not study/), with their sizes; names use `/` below the folder. */
async function localFiles(dir: string, rel = ""): Promise<{ name: string; size: number }[]> {
  const entries = await readdir(path.join(dir, rel), { withFileTypes: true });
  const out: { name: string; size: number }[] = [];
  for (const entry of entries) {
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.name.startsWith(".") || (rel === "" && (entry.name === STUDY_DIR || entry.name === "course.json"))) continue;
    if (entry.isDirectory()) out.push(...(await localFiles(dir, name)));
    else if (entry.isFile()) out.push({ name, size: (await stat(path.join(dir, name))).size });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function localCourseJson(dir: string): Promise<Course | null> {
  try {
    const parsed = CourseSchema.safeParse(JSON.parse(await readFile(path.join(dir, "course.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const running = (dir: string) => currentJob(dir)?.status === "running";

async function localLock(dir: string): Promise<string | null> {
  if (running(dir)) return JOB_RUNNING;
  if (await readyForMocks(dir)) return READ_ALREADY;
  return null;
}

/** A free trash path for `name` under `<root>/.trash/`: never replaces anything there. */
async function trashPath(root: string, name: string): Promise<string> {
  const trash = path.join(root, TRASH_DIR);
  await mkdir(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  for (let i = 1; ; i++) {
    const target = path.join(trash, `${name}-${stamp}${i > 1 ? `-${i}` : ""}`);
    if (!existsSync(target)) return target;
  }
}

/** The course folder for a request, or the response that refuses it. */
function localCourse(env: ActionEnv, course: string): string | Response {
  return courseDir(env.root, course) ?? failure("No such course.", 404);
}

/**
 * Before a change to the files: returns a function to call after it, which sets study/.redo-pending (prep then redoes
 * every output until one finishes) and drops course.json when it was made by prep's discovery (it equals what the folder
 * gave before the change), so the next "Read my course" discovers the new set. A course.json the owner wrote is kept.
 */
async function forgetDiscovery(dir: string): Promise<() => Promise<void>> {
  const current = await localCourseJson(dir);
  const discovered = current ? await discoverCourse(dir) : null;
  const drop = current && discovered && sameCourse(current, discovered);
  return async () => {
    await markRedo(dir);
    if (drop) await rm(path.join(dir, "course.json"), { force: true });
  };
}

/** The files changed: prep redoes every output until one finishes (lib/study/workspace.ts REDO_MARKER). */
async function markRedo(dir: string): Promise<void> {
  const marker = path.join(dir, ...REDO_MARKER.split("/"));
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, "files changed\n");
}

export async function createCourseAction(request: Request, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const body = await readJsonBody(request, NameOptions);
  if ("error" in body) return failure(body.error, 400);
  const base = courseFolderName(body.data.name);
  if (!base) return failure("Give the course a name with letters or numbers.", 400);
  await mkdir(env.root, { recursive: true });
  for (let i = 1; i < 1000; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    try {
      await mkdir(path.join(env.root, id));
      return json({ id, name: id }, 201);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return failure(`The course folder could not be made: ${(e as Error).message}`, 500);
    }
  }
  return failure("Too many courses have that name. Choose another.", 409);
}

export async function renameCourseAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const dir = localCourse(env, course);
  if (dir instanceof Response) return dir;
  const body = await readJsonBody(request, NameOptions);
  if ("error" in body) return failure(body.error, 400);
  const base = courseFolderName(body.data.name);
  if (!base) return failure("Give the course a name with letters or numbers.", 400);
  if (base === course) return json({ id: course, name: course }, 200);
  if (running(dir)) return failure(JOB_RUNNING, 409);
  for (let i = 1; i < 1000; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    const target = path.join(env.root, id);
    // Claim the name atomically (mkdir fails if it exists), then move the course onto the empty folder just made.
    try {
      await mkdir(target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      return failure(`The course could not be renamed: ${(e as Error).message}`, 500);
    }
    try {
      await rename(dir, target);
    } catch (e) {
      await rmdir(target).catch(() => {});
      return failure(`The course could not be renamed: ${(e as Error).message}`, 500);
    }
    return json({ id, name: id }, 200);
  }
  return failure("Too many courses have that name. Choose another.", 409);
}

/** Moves the course folder to `<root>/.trash/` (nothing is deleted), after the confirm step. */
export async function deleteCourseAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const dir = localCourse(env, course);
  if (dir instanceof Response) return dir;
  const body = await readJsonBody(request, DeleteOptions);
  if ("error" in body) return failure(body.error, 400);
  if (body.data.confirm?.trim().toLowerCase() !== CONFIRM_DELETE) return failure(`Type “${CONFIRM_DELETE}” to confirm.`, 400);
  if (running(dir)) return failure(JOB_RUNNING, 409);
  await rename(dir, await trashPath(env.root, course));
  return json({ deleted: true }, 200);
}

export async function courseFilesView(root: string, course: string): Promise<CourseFilesView | null> {
  const dir = courseDir(root, course);
  if (!dir) return null;
  const files = await localFiles(dir);
  const locked = await localLock(dir);
  return {
    files: kindsOf(files, await localCourseJson(dir)),
    editable: locked === null,
    locked,
    total_bytes: files.reduce((t, f) => t + f.size, 0),
    limits: { file_bytes: FILE_LIMIT_BYTES, course_bytes: COURSE_LIMIT_BYTES },
  };
}

export async function addFileAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = foreignPost(request, env) ?? uploadShape(request);
  if (refused) return refused;
  const dir = localCourse(env, course);
  if (dir instanceof Response) return dir;
  const locked = await localLock(dir);
  if (locked) return failure(locked, 409);
  const used = (await localFiles(dir)).reduce((t, f) => t + f.size, 0);
  const upload = await readUpload(request, COURSE_LIMIT_BYTES - used);
  if (upload instanceof Response) return upload;
  const forget = await forgetDiscovery(dir);
  for (let n = 1; n < 1000; n++) {
    const name = serverFileName(upload.kind, upload.original, upload.type, n);
    try {
      await writeFile(path.join(dir, name), upload.bytes, { flag: "wx" });
      await forget();
      return json({ file: name }, 200);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return failure(`The file could not be saved: ${(e as Error).message}`, 500);
    }
  }
  return failure("Too many files have that name. Rename the file and add it again.", 409);
}

/** Moves one listed file of the course to `<root>/.trash/` (nothing is deleted). */
export async function removeFileAction(request: Request, course: string, env: ActionEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const dir = localCourse(env, course);
  if (dir instanceof Response) return dir;
  const body = await readJsonBody(request, RemoveFileOptions);
  if ("error" in body) return failure(body.error, 400);
  const locked = await localLock(dir);
  if (locked) return failure(locked, 409);
  const name = body.data.name;
  if (!(await localFiles(dir)).some((f) => f.name === name)) return failure("No such file.", 404);
  const forget = await forgetDiscovery(dir);
  const folder = await trashPath(env.root, `${course}-files`);
  await mkdir(folder);
  await rename(path.join(dir, name), path.join(folder, path.basename(name)));
  await forget();
  return json({ removed: name }, 200);
}
