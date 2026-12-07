import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import convertHeic from "heic-convert";
import sharp from "sharp";
import { z } from "zod";
import { VIEWER_HEADER } from "@/lib/app/access";
import { untrustedPost, untrustedUpload } from "@/lib/app/actions";
import { FileAttemptStore } from "@/lib/app/attempt-store";
import { currentJob, startJob } from "@/lib/app/jobs";
import type { Job } from "@/lib/app/jobs";
import { mockFileAction, mockFolder } from "@/lib/app/mock";
import type { MockEnv } from "@/lib/app/mock";
import { pageImages } from "@/lib/pipeline";
import type { InputFile } from "@/lib/pipeline";
import { ReadingSetSchema, RenderedExamSchema } from "@/lib/schemas";
import type { Reading, ReadingSet, RenderedExam } from "@/lib/schemas";
import { checkPages, gradeMock, readMock, saveConfirmedReadings } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";
import { LOW_CONFIDENCE } from "@/lib/study/report";
import type { Attempt } from "@/lib/timer/store";
import { stampUpload } from "@/lib/timer/timer";
import type { Result } from "@/lib/utils/result";

export type Timing = { time_used_minutes: number | null; minutes_late: number };

/** The submit screens' environment: the mock one, plus the read and grade steps (tests inject stand-ins; the app uses the real, paid ones). */
export type SubmitEnv = MockEnv & {
  study?: {
    readMock?: (courseDir: string, n: number, uploads: string[], io: StudyIo) => Promise<Result<unknown>>;
    gradeMock?: (courseDir: string, n: number, uploads: string[], io: StudyIo, timing: Timing) => Promise<Result<unknown>>;
  };
};

type Found = NonNullable<ReturnType<typeof mockFolder>>;

const MIN = 60_000;
/** Largest photo or PDF taken, per file. */
export const UPLOAD_LIMIT_BYTES = 25 * 1024 * 1024;
const NO_MOCK = "No such mock.";
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string, status: number) => json({ error }, status);
const nowOf = (env: Pick<MockEnv, "now">) => (env.now ? env.now() : new Date());
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- uploads/ and its index ----------

export type Ext = "jpg" | "png" | "heic" | "pdf";
export const MIME: Record<Ext, string> = { jpg: "image/jpeg", png: "image/png", heic: "image/heic", pdf: "application/pdf" };
/** The only names a file in uploads/ can have: made by the server, `<ms timestamp>-<index>.<type>`. */
export const SERVER_NAME = /^\d{13}-\d{1,4}\.(jpg|png|heic|pdf)$/;
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

/** The file's type from its first bytes (never from its name or the browser's word): JPEG, PNG, HEIC or PDF, else null. */
export function sniffType(b: Uint8Array): Ext | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "png";
  if (b.length >= 5 && ascii(0, 5) === "%PDF-") return "pdf";
  if (b.length >= 12 && ascii(4, 8) === "ftyp" && HEIF_BRANDS.has(ascii(8, 12))) return "heic";
  return null;
}

const UploadEntrySchema = z.object({
  file: z.string().regex(SERVER_NAME),
  type: z.enum(["jpg", "png", "heic", "pdf"]),
  size: z.number().int().nonnegative(),
  uploaded_at: z.string(),
  /** Minutes after the deadline (0 when on time); null when the mock was never started in the app. */
  minutes_late: z.number().nullable(),
});
export const UploadIndexSchema = z.object({ uploads: z.array(UploadEntrySchema) });
export type UploadEntry = z.infer<typeof UploadEntrySchema>;

const uploadsDir = (found: Found) => path.join(found.dir, "uploads");
const indexFile = (found: Found) => path.join(uploadsDir(found), "index.json");

/** The uploads in the order they came, leaving out any whose file is gone. Throws when index.json is unreadable. */
async function readIndex(found: Found): Promise<UploadEntry[]> {
  let text: string;
  try {
    text = await readFile(indexFile(found), "utf8");
  } catch {
    return [];
  }
  let parsed;
  try {
    parsed = UploadIndexSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = null;
  }
  if (!parsed?.success) throw new Error("uploads/index.json is unreadable. Delete it and upload the photos again.");
  return parsed.data.uploads.filter((u) => existsSync(path.join(uploadsDir(found), u.file)));
}

async function writeIndex(found: Found, uploads: UploadEntry[]): Promise<void> {
  const file = indexFile(found);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ uploads }, null, 2) + "\n");
  await rename(tmp, file);
}

/** uploads/ as a real folder inside the mock folder (never through a symlink), made when missing. */
async function ensureUploadsDir(found: Found): Promise<string | null> {
  const dir = uploadsDir(found);
  const info = await lstat(dir).catch(() => null);
  if (info === null) {
    await mkdir(dir);
    return dir;
  }
  return info.isDirectory() ? dir : null;
}

const locks = new Map<string, Promise<unknown>>();
/** One change to a mock's uploads at a time (a promise-chain mutex per folder). */
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return run;
}

export const isImage = (u: UploadEntry) => u.type !== "pdf";

// ---------- which photos the readings came from ----------

const readSetFile = (found: Found) => path.join(uploadsDir(found), "read-set.json");
export const setOf = (uploads: UploadEntry[]) => uploads.filter(isImage).map((u) => u.file).sort();
const ReadSetSchema = z.object({ files: z.array(z.string()) });

/** Written when a read succeeds: the photos it read. */
async function writeReadSet(found: Found, files: string[]): Promise<void> {
  const file = readSetFile(found);
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify({ files: [...files].sort() }, null, 2) + "\n");
  await rename(tmp, file);
}

/** True when readings.json exists but was not read from exactly the photos uploaded now (or it is unknown which photos it came from). */
async function readingsStale(found: Found, uploads: UploadEntry[]): Promise<boolean> {
  if (!existsSync(path.join(found.dir, "readings.json"))) return false;
  try {
    const parsed = ReadSetSchema.safeParse(JSON.parse(await readFile(readSetFile(found), "utf8")));
    if (!parsed.success) return true;
    const now = setOf(uploads);
    const read = [...parsed.data.files].sort();
    return now.length !== read.length || now.some((f, i) => f !== read[i]);
  } catch {
    return true;
  }
}

export const STALE = "Your photos changed since they were read — read again.";
const uploadPaths = (found: Found, uploads: UploadEntry[]) => uploads.filter(isImage).map((u) => path.join(uploadsDir(found), u.file));

async function readAttempt(found: Found): Promise<Attempt | null> {
  try {
    return await new FileAttemptStore(found.dir).get(path.basename(found.dir));
  } catch {
    return null;
  }
}

// ---------- the free page checklist ----------

export type PhotoStatus = "page" | "duplicate" | "foreign" | "pdf" | "unchecked";
export type ChecklistPhoto = { file: string; type: Ext; minutes_late: number | null; page: number | null; status: PhotoStatus; note: string };
export type Checklist = {
  expected_pages: number | null;
  found: number[];
  missing: number[];
  duplicate: number[];
  foreign: { file: string; reason: string }[];
  photos: ChecklistPhoto[];
  /** Why the photos could not be checked (an undecodable photo, an unreadable exam.json); null when they were. */
  error: string | null;
};

const PageCount = z.object({ layout_manifest: z.object({ page_count: z.number().int().positive() }) });

async function pageCount(found: Found): Promise<number | null> {
  try {
    const parsed = PageCount.safeParse(JSON.parse(await readFile(path.join(found.dir, "exam.json"), "utf8")));
    return parsed.success ? parsed.data.layout_manifest.page_count : null;
  } catch {
    return null;
  }
}

const FOREIGN_NOTE: Record<string, string> = {
  "belongs to another exam": "From another test — not used. Remove it.",
  "no readable page code": "No page code found — retake it so the code in the corner is sharp and in the picture.",
};
export const PDF_REFUSED = "PDFs can't be read yet — take a photo of each page instead";

/** Largest picture decoded at upload (a phone photo is 12–50 megapixels). */
export const MAX_PIXELS = 100_000_000;
const DECODE_TIMEOUT_MS = 20_000;
const TOO_LARGE = "That picture is too large (over 100 megapixels). Take it again at a normal camera setting.";
const UNREADABLE = "That photo could not be opened. Take it again, or export it as JPEG.";

/**
 * The largest image size a HEIC file declares in its `ispe` (image spatial extent) boxes, read from the bytes without
 * decoding; null when it declares none. Box layout: size, "ispe", version/flags (4 bytes), width (4), height (4).
 */
export function heicPixels(b: Uint8Array): number | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let most: number | null = null;
  for (let i = 4; i + 16 <= b.length; i++) {
    if (b[i] !== 0x69 || b[i + 1] !== 0x73 || b[i + 2] !== 0x70 || b[i + 3] !== 0x65) continue; // "ispe"
    const pixels = view.getUint32(i + 8) * view.getUint32(i + 12);
    most = Math.max(most ?? 0, pixels);
  }
  return most;
}

/**
 * Whether the whole picture decodes (HEIC through the same converter the reader uses), so one bad file cannot block the
 * checklist. Bounded: the declared size is checked before decoding (at most MAX_PIXELS), and the decode gets 20 s.
 * Null when it decodes; else the reason to show.
 */
export async function decodeProblem(bytes: Uint8Array, type: Exclude<Ext, "pdf">): Promise<string | null> {
  try {
    if (type === "heic") {
      const pixels = heicPixels(bytes);
      if (pixels === null || pixels === 0) return UNREADABLE;
      if (pixels > MAX_PIXELS) return TOO_LARGE;
    } else {
      // Reads the header only; no limit here so the declared size can be reported, the decode below is limited.
      const { width, height } = await sharp(bytes, { limitInputPixels: false }).metadata();
      if (!width || !height) return UNREADABLE;
      if (width * height > MAX_PIXELS) return TOO_LARGE;
    }
  } catch {
    return UNREADABLE;
  }
  const decode = async (): Promise<string | null> => {
    try {
      const picture = type === "heic" ? new Uint8Array(await convertHeic({ buffer: bytes, format: "JPEG", quality: 0.5 })) : bytes;
      await sharp(picture, { failOn: "error", limitInputPixels: MAX_PIXELS }).resize(32).raw().toBuffer();
      return null;
    } catch (e) {
      return /pixel limit/i.test(message(e)) ? TOO_LARGE : UNREADABLE;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("That photo took too long to open. Take it again, or export it as JPEG."), DECODE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([decode(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const PDF_NOTE = "PDFs cannot be checked or read yet — take a photo of each page instead.";

/** Which page each photo is, and which pages are missing, duplicate or from another test. Free: page codes only, no model. */
async function checklistOf(found: Found, uploads: UploadEntry[]): Promise<Checklist> {
  const expected = await pageCount(found);
  const images = uploads.filter(isImage);
  return checklistFrom(expected, uploads, images.length === 0 ? null : await checkPages(found.courseDir, found.n, uploadPaths(found, uploads)));
}

/** The checklist from the page check's result (`checked`: null when there are no photos to check). Shared with the hosted store. */
export function checklistFrom(expected: number | null, uploads: UploadEntry[], checked: Awaited<ReturnType<typeof checkPages>> | null): Checklist {
  const all = expected === null ? [] : Array.from({ length: expected }, (_, i) => i + 1);
  const base = (u: UploadEntry, status: PhotoStatus, note: string, page: number | null = null): ChecklistPhoto => ({ file: u.file, type: u.type, minutes_late: u.minutes_late, page, status, note });
  const images = uploads.filter(isImage);
  if (images.length === 0 || checked === null) {
    return { expected_pages: expected, found: [], missing: all, duplicate: [], foreign: [], photos: uploads.map((u) => base(u, "pdf", PDF_NOTE)), error: null };
  }
  if (checked.error !== null) {
    return {
      expected_pages: expected,
      found: [],
      missing: [],
      duplicate: [],
      foreign: [],
      photos: uploads.map((u) => (isImage(u) ? base(u, "unchecked", "Not checked.") : base(u, "pdf", PDF_NOTE))),
      error: checked.error,
    };
  }
  const { report, pageForUpload } = checked.data;
  const foreignAt = new Map(report.foreign.map((f) => [f.upload_index, f.reason]));
  const statusOf = new Map<string, ChecklistPhoto>();
  images.forEach((u, i) => {
    const page = pageForUpload[i] ?? null;
    const reason = foreignAt.get(i);
    if (page !== null) statusOf.set(u.file, base(u, "page", `Page ${page}`, page));
    else if (reason !== undefined) statusOf.set(u.file, base(u, "foreign", FOREIGN_NOTE[reason] ?? `Not used: ${reason}.`));
    else statusOf.set(u.file, base(u, "duplicate", "Another copy of a page already here — not used."));
  });
  const photos = uploads.map((u) => statusOf.get(u.file) ?? base(u, "pdf", PDF_NOTE));
  return {
    expected_pages: report.expected_pages,
    found: [...new Set(pageForUpload.filter((p): p is number => p !== null))].sort((a, b) => a - b),
    missing: report.missing,
    duplicate: report.duplicate,
    foreign: report.foreign.map((f) => ({ file: images[f.upload_index]?.file ?? "", reason: f.reason })),
    photos,
    error: null,
  };
}

// ---------- upload and remove (free) ----------

/** One photo or PDF of answer pages (free). Saved in uploads/ under a server-made name; returns it and the updated checklist. */
export async function uploadAction(request: Request, course: string, rawN: string, env: SubmitEnv): Promise<Response> {
  const refused = untrustedUpload(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  // The size is known before anything is read: the server reads no more than content-length says.
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared.trim())) return failure("Send the photo with its size (content-length).", 411);
  if (Number(declared) > UPLOAD_LIMIT_BYTES + 1024 * 1024) return failure("That file is over 25 MB. Upload a smaller photo.", 413);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure("The upload could not be read. Try again.", 400);
  }
  const file = form.get("file");
  if (file === null || typeof file === "string") return failure("No file was sent.", 400);
  if (file.size === 0) return failure("That file is empty.", 400);
  if (file.size > UPLOAD_LIMIT_BYTES) return failure("That file is over 25 MB. Upload a smaller photo.", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffType(bytes);
  if (type === "pdf") return failure(PDF_REFUSED, 415);
  if (!type) return failure("Upload a photo (JPEG, PNG or HEIC).", 415);
  const problem = await decodeProblem(bytes, type);
  if (problem) return failure(problem, 415);

  const now = nowOf(env);
  const attempt = await readAttempt(found);
  const minutes_late = attempt ? stampUpload(attempt, now).minutes_late : null;
  try {
    const saved = await withLock(found.dir, async () => {
      const dir = await ensureUploadsDir(found);
      if (!dir) throw new Error("uploads/ in this mock is not a folder.");
      const uploads = await readIndex(found);
      // The name is made here, never from the browser's file name. "wx": an existing file is never replaced.
      for (let i = 0; i < 10_000; i++) {
        const name = `${now.getTime()}-${i}.${type}`;
        try {
          await writeFile(path.join(dir, name), bytes, { flag: "wx" });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw e;
        }
        const entry: UploadEntry = { file: name, type, size: bytes.length, uploaded_at: now.toISOString(), minutes_late };
        await writeIndex(found, [...uploads, entry]);
        return { entry, uploads: [...uploads, entry] };
      }
      throw new Error("Too many uploads at once. Try again.");
    });
    return json({ upload: { file: saved.entry.file, minutes_late }, checklist: await checklistOf(found, saved.uploads) }, 200);
  } catch (e) {
    return failure(`The photo could not be saved: ${message(e)}`, 500);
  }
}

export const RemoveOptions = z.object({ file: z.string() }).strict();

export async function readJsonBody<T>(request: Request, schema: z.ZodType<T>): Promise<{ data: T } | { error: string }> {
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

/** Removes one uploaded photo (free) by its server name; returns the updated checklist. */
export async function removeUploadAction(request: Request, course: string, rawN: string, env: SubmitEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const body = await readJsonBody(request, RemoveOptions);
  if ("error" in body) return failure(body.error, 400);
  const name = body.data.file;
  if (!SERVER_NAME.test(name)) return failure("No such photo.", 400);
  try {
    const left = await withLock(found.dir, async () => {
      const uploads = await readIndex(found);
      if (!uploads.some((u) => u.file === name)) return null;
      const rest = uploads.filter((u) => u.file !== name);
      await writeIndex(found, rest);
      await unlink(path.join(uploadsDir(found), name)).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
      return rest;
    });
    if (left === null) return failure("No such photo.", 404);
    return json({ checklist: await checklistOf(found, left) }, 200);
  } catch (e) {
    return failure(`The photo could not be removed: ${message(e)}`, 500);
  }
}

/** Serves a mock's allowlisted files, and its uploaded photos (`upload-<server name>`, only names listed in uploads/index.json). */
export async function fileAction(course: string, rawN: string, name: string, env: SubmitEnv): Promise<Response> {
  if (!name.startsWith("upload-")) return mockFileAction(course, rawN, name, env);
  const file = name.slice("upload-".length);
  if (!SERVER_NAME.test(file)) return failure("No such file.", 404);
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  let entry: UploadEntry | undefined;
  try {
    entry = (await readIndex(found)).find((u) => u.file === file);
  } catch {
    entry = undefined;
  }
  if (!entry) return failure("No such file.", 404);
  let bytes: Buffer;
  try {
    bytes = await readFile(path.join(uploadsDir(found), entry.file));
  } catch {
    return failure("No such file.", 404);
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "content-type": MIME[entry.type], "cache-control": "no-store", "x-content-type-options": "nosniff", "content-disposition": `inline; filename="${entry.file}"` },
  });
}

// ---------- read, confirm, grade (paid) ----------

export const NoOptions = z.object({}).strict();

async function loadReadings(found: Found): Promise<ReadingSet | null> {
  try {
    const parsed = ReadingSetSchema.safeParse(JSON.parse(await readFile(path.join(found.dir, "readings.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function loadExam(found: Found): Promise<RenderedExam | null> {
  try {
    const parsed = RenderedExamSchema.safeParse(JSON.parse(await readFile(path.join(found.dir, "exam.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A reading to check by eye: on a page that was handed in, and unreadable or below LOW_CONFIDENCE (as the report flags it). */
export const unsure = (r: Reading) => r.page !== null && (r.state === "unreadable" || r.confidence < LOW_CONFIDENCE);

/** Time used: from the start to the first upload or time-up, whichever came first (null without an attempt). Lateness: the latest upload's. */
async function timingOf(found: Found, uploads: UploadEntry[]): Promise<Timing> {
  return timingFrom(await readAttempt(found), uploads);
}

/** timingOf for a given attempt (null when the mock was never started in the app). Shared with the hosted store. */
export function timingFrom(attempt: Attempt | null, uploads: UploadEntry[]): Timing {
  const minutes_late = Math.max(0, ...uploads.map((u) => u.minutes_late ?? 0));
  if (!attempt) return { time_used_minutes: null, minutes_late };
  const ends = [attempt.time_up_at, ...uploads.map((u) => u.uploaded_at)].filter((t): t is string => t !== null).map((t) => Date.parse(t)).filter(Number.isFinite);
  if (ends.length === 0) return { time_used_minutes: null, minutes_late };
  const used = (Math.min(...ends) - Date.parse(attempt.started_at)) / MIN;
  return { time_used_minutes: Math.max(0, Math.round(used)), minutes_late };
}

function started(result: Result<{ id: string }>): Response {
  return result.error === null ? json({ id: result.data.id }, 202) : failure(result.error, result.status);
}

/** "Read my answers" (paid): reads the uploaded photos with the model in a background job. Returns `{ id }` (202). */
export async function readAction(request: Request, course: string, rawN: string, env: SubmitEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const body = await readJsonBody(request, NoOptions);
  if ("error" in body) return failure(body.error, 400);
  let uploads: UploadEntry[];
  try {
    uploads = await readIndex(found);
  } catch (e) {
    return failure(message(e), 409);
  }
  const files = uploadPaths(found, uploads);
  if (files.length === 0) return failure("Upload photos of your pages first.", 409);
  const run = env.study?.readMock ?? readMock;
  const names = setOf(uploads);
  return started(
    startJob(
      found.courseDir,
      "read",
      async (io) => {
        const result = await run(found.courseDir, found.n, files, io);
        // Only a read that finished counts as reading this set of photos.
        if (result.error === null) await writeReadSet(found, names);
        return result;
      },
      { makeIo: env.makeIo, n: found.n },
    ),
  );
}

async function startGrade(found: Found, env: SubmitEnv, uploads: UploadEntry[]): Promise<Response> {
  const timing = await timingOf(found, uploads);
  const files = uploadPaths(found, uploads);
  const run = env.study?.gradeMock ?? gradeMock;
  return started(startJob(found.courseDir, "grade", (io) => run(found.courseDir, found.n, files, io, timing), { makeIo: env.makeIo, n: found.n }));
}

/** "Grade" (paid): grades readings.json in a background job, with the time used and minutes late from the attempt and uploads. */
export async function gradeAction(request: Request, course: string, rawN: string, env: SubmitEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const body = await readJsonBody(request, NoOptions);
  if ("error" in body) return failure(body.error, 400);
  if (!(await loadReadings(found))) return failure("Read your answers first.", 409);
  let uploads: UploadEntry[];
  try {
    uploads = await readIndex(found);
  } catch (e) {
    return failure(message(e), 409);
  }
  if (await readingsStale(found, uploads)) return failure(STALE, 409);
  return startGrade(found, env, uploads);
}

const Edit = z
  .object({
    number: z.number().int().positive(),
    state: z.enum(["answered", "blank"]),
    selected_option: z.string().nullable().optional(),
    transcription: z.string().max(20_000).nullable().optional(),
  })
  .strict();
export const ConfirmOptions = z.object({ readings: z.array(Edit).max(1000) }).strict();

/** The owner's answers applied to the readings (each edited one counts as sure: confidence 1); every unsure reading must be in `list`. */
export function applyEdits(readings: ReadingSet, exam: RenderedExam, list: z.infer<typeof Edit>[]): { readings: Reading[] } | { error: string } {
  const fail = (error: string) => ({ error });
  const edits = new Map<number, z.infer<typeof Edit>>();
  for (const edit of list) {
    if (edits.has(edit.number)) return fail(`Question ${edit.number} is listed twice.`);
    edits.set(edit.number, edit);
  }
  const left = readings.readings.filter((r) => unsure(r) && !edits.has(r.number)).map((r) => r.number);
  if (left.length > 0) return fail(`Confirm every reading marked unsure (question${left.length === 1 ? "" : "s"} ${left.join(", ")}).`);

  const next: Reading[] = [];
  for (const r of readings.readings) {
    const edit = edits.get(r.number);
    if (!edit) {
      next.push(r);
      continue;
    }
    const q = exam.questions.find((x) => x.number === r.number);
    if (!q) return fail(`Question ${r.number} is not in this mock.`);
    if (edit.state === "blank") {
      next.push({ ...r, state: "blank", transcription: null, selected_option: null, confidence: 1 });
    } else if (q.options) {
      const labels = q.options.map((o) => o.label);
      if (!edit.selected_option || !labels.includes(edit.selected_option)) return fail(`Question ${r.number}: choose one of ${labels.join(", ")}, or mark it blank.`);
      next.push({ ...r, state: "answered", transcription: null, selected_option: edit.selected_option, confidence: 1 });
    } else {
      const text = edit.transcription?.trim() ?? "";
      if (!text) return fail(`Question ${r.number}: type your answer, or mark it blank.`);
      next.push({ ...r, state: "answered", transcription: text, selected_option: null, confidence: 1 });
    }
  }
  for (const n of edits.keys()) if (!readings.readings.some((r) => r.number === n)) return fail(`Question ${n} is not in this mock.`);

  return { readings: next };
}

/**
 * "Confirm and grade" (paid): applies the owner's answers to the unsure readings (each then counts as sure: confidence 1),
 * saves readings.json as an owner edit, then grades it in a background job. Every unsure reading must be confirmed.
 */
export async function confirmAction(request: Request, course: string, rawN: string, env: SubmitEnv): Promise<Response> {
  const refused = untrustedPost(request, env);
  if (refused) return refused;
  const found = mockFolder(env.root, course, rawN);
  if (!found) return failure(NO_MOCK, 404);
  const body = await readJsonBody(request, ConfirmOptions);
  if ("error" in body) return failure(body.error, 400);
  if (currentJob(found.courseDir)?.status === "running") return failure("A job is already running on this course. Wait for it to finish.", 409);
  const readings = await loadReadings(found);
  if (!readings) return failure("Read your answers first.", 409);
  let uploads: UploadEntry[];
  try {
    uploads = await readIndex(found);
  } catch (e) {
    return failure(message(e), 409);
  }
  if (await readingsStale(found, uploads)) return failure(STALE, 409);
  const exam = await loadExam(found);
  if (!exam) return failure("This mock's exam.json is unreadable.", 409);

  const applied = applyEdits(readings, exam, body.data.readings);
  if ("error" in applied) return failure(applied.error, 400);

  const saved = await saveConfirmedReadings(found.courseDir, found.n, { ...readings, readings: applied.readings });
  if (saved.error !== null) return failure(saved.error, saved.status);
  return startGrade(found, env, uploads);
}

// ---------- what the screens show ----------

/** The course's latest job when it is a read or grade of mock `n` (a job that names no mock counts as this one's). */
export const ReadOrGrade = (job: Job | null, n: number) => (job && (job.kind === "read" || job.kind === "grade") && (job.n === undefined || job.n === n) ? job : null);

export type SubmitPage = {
  course: string;
  n: number;
  title: string | null;
  checklist: Checklist;
  /** Null until the answers have been read. */
  read: { unsure: number } | null;
  /** The readings came from other photos than the ones uploaded now: read again before reviewing or grading. */
  stale: boolean;
  graded: boolean;
  /** Graded from the current readings.json (it was not read or confirmed again after grading). */
  graded_current: boolean;
  /** The latest read or grade job on the course. */
  job: Job | null;
};

const mtime = async (file: string) => (await stat(file).catch(() => null))?.mtimeMs ?? 0;

const GradeFacts = z.object({ total_points: z.number(), max_points: z.number() });

async function gradeFacts(found: Found): Promise<z.infer<typeof GradeFacts> | null> {
  try {
    const parsed = GradeFacts.safeParse(JSON.parse(await readFile(path.join(found.dir, "grade.json"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The submit screen: uploads with the free checklist, whether the answers were read (and how many readings are unsure), the job. */
export async function submitPage(root: string, course: string, rawN: string): Promise<SubmitPage | null> {
  const found = mockFolder(root, course, rawN);
  if (!found) return null;
  const exam = await loadExam(found);
  let checklist: Checklist;
  let uploads: UploadEntry[] = [];
  try {
    uploads = await readIndex(found);
    checklist = await checklistOf(found, uploads);
  } catch (e) {
    checklist = { expected_pages: exam?.layout_manifest.page_count ?? null, found: [], missing: [], duplicate: [], foreign: [], photos: [], error: message(e) };
  }
  const readings = await loadReadings(found);
  return {
    course,
    n: found.n,
    title: exam?.title ?? null,
    checklist,
    read: readings ? { unsure: readings.readings.filter(unsure).length } : null,
    stale: await readingsStale(found, uploads),
    graded: (await gradeFacts(found)) !== null,
    graded_current: (await gradeFacts(found)) !== null && (await mtime(path.join(found.dir, "grade.json"))) >= (await mtime(path.join(found.dir, "readings.json"))),
    job: ReadOrGrade(currentJob(found.courseDir), found.n),
  };
}

const PAGE_PT: Record<RenderedExam["layout_manifest"]["paper_size"], { w: number; h: number }> = { letter: { w: 612, h: 792 }, a4: { w: 595.28, h: 841.89 } };
const CROP_MARGIN_PT = 24;

/** The answer area of a page photo, as a JPEG data URL; null when there is no box or the crop fails. Boxes are in points from the top left. */
async function cropAnswer(image: Uint8Array, paper: { w: number; h: number }, boxes: { x: number; y: number; width: number; height: number }[]): Promise<string | null> {
  if (boxes.length === 0) return null;
  try {
    const { width: W, height: H } = await sharp(image).metadata();
    if (!W || !H) return null;
    const sx = W / paper.w;
    const sy = H / paper.h;
    const x0 = Math.max(0, Math.floor((Math.min(...boxes.map((b) => b.x)) - CROP_MARGIN_PT) * sx));
    const y0 = Math.max(0, Math.floor((Math.min(...boxes.map((b) => b.y)) - CROP_MARGIN_PT) * sy));
    const x1 = Math.min(W, Math.ceil((Math.max(...boxes.map((b) => b.x + b.width)) + CROP_MARGIN_PT) * sx));
    const y1 = Math.min(H, Math.ceil((Math.max(...boxes.map((b) => b.y + b.height)) + CROP_MARGIN_PT) * sy));
    if (x1 - x0 < 8 || y1 - y0 < 8) return null;
    const out = await sharp(image).extract({ left: x0, top: y0, width: x1 - x0, height: y1 - y0 }).resize({ width: 900, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return `data:image/jpeg;base64,${out.toString("base64")}`;
  } catch {
    return null;
  }
}

export type ReviewItem = {
  number: number;
  type: string;
  prompt: string;
  /** Option labels for a choice question; null otherwise (answer typed in a box). */
  options: string[] | null;
  reading: Pick<Reading, "state" | "transcription" | "selected_option" | "confidence">;
  /** The answer area cut from the page photo; null when it cannot be cut. */
  crop: string | null;
};
export type ReviewPage = { course: string; n: number; title: string | null; items: ReviewItem[]; stale: boolean; graded: boolean; job: Job | null };

/** The review screen: each unsure reading with its answer area cropped from the photo (placing photos is free: page codes only). */
export async function reviewPage(root: string, course: string, rawN: string): Promise<ReviewPage | null> {
  const found = mockFolder(root, course, rawN);
  if (!found) return null;
  const exam = await loadExam(found);
  const readings = await loadReadings(found);
  let all: UploadEntry[] = [];
  try {
    all = await readIndex(found);
  } catch {
    all = [];
  }
  const stale = await readingsStale(found, all);
  const base = { course, n: found.n, title: exam?.title ?? null, stale, graded: (await gradeFacts(found)) !== null, job: ReadOrGrade(currentJob(found.courseDir), found.n) };
  // Stale readings are not shown: their crops would come from other photos than the ones read.
  if (!exam || !readings || stale) return { ...base, items: [] };
  const items = await reviewItemsFrom(exam, readings, () =>
    Promise.all(all.filter(isImage).map(async (u) => ({ name: u.file, mime: MIME[u.type], bytes: new Uint8Array(await readFile(path.join(uploadsDir(found), u.file))) }))),
  );
  return { ...base, items };
}

/** The unsure readings with their answer areas cut from the photos (`photos` is called only when there are some). Shared with the hosted store. */
export async function reviewItemsFrom(exam: RenderedExam, readings: ReadingSet, photos: () => Promise<InputFile[]>): Promise<ReviewItem[]> {
  const doubtful = readings.readings.filter(unsure);
  let pages: (InputFile | undefined)[] = [];
  if (doubtful.length > 0) {
    try {
      const loaded = await photos();
      const placed = loaded.length > 0 ? await pageImages(exam, loaded) : null;
      pages = placed && placed.error === null ? placed.data : [];
    } catch {
      pages = [];
    }
  }
  const paper = PAGE_PT[exam.layout_manifest.paper_size];
  const items: ReviewItem[] = [];
  for (const r of doubtful) {
    const q = exam.questions.find((x) => x.number === r.number);
    if (!q) continue;
    const image = r.page !== null ? pages[r.page - 1] : undefined;
    const boxes = r.page !== null ? (exam.layout_manifest.pages[r.page - 1]?.questions.find((x) => x.number === r.number)?.answer_boxes ?? []) : [];
    items.push({
      number: r.number,
      type: q.type.replace(/_/g, " "),
      prompt: q.prompt_md,
      options: q.options ? q.options.map((o) => o.label) : null,
      reading: { state: r.state, transcription: r.transcription, selected_option: r.selected_option, confidence: r.confidence },
      crop: image ? await cropAnswer(image.bytes, paper, boxes) : null,
    });
  }
  return items;
}

export type ReportPage = { course: string; n: number; title: string | null; graded: boolean; total: number | null; max: number | null; report: boolean; key: boolean };

/** The report screen: the total, and the report and key only once graded (the key stays hidden until then, even if key.pdf exists). */
export async function reportPage(root: string, course: string, rawN: string): Promise<ReportPage | null> {
  const found = mockFolder(root, course, rawN);
  if (!found) return null;
  const grade = await gradeFacts(found);
  const exam = await loadExam(found);
  const graded = grade !== null;
  return {
    course,
    n: found.n,
    title: exam?.title ?? null,
    graded,
    total: grade?.total_points ?? null,
    max: grade?.max_points ?? null,
    report: graded && existsSync(path.join(found.dir, "report.html")),
    key: graded && existsSync(path.join(found.dir, "key.pdf")),
  };
}

// ---------- the phone link ----------

/** True only when the server marked this request as coming from this computer (see stampViewer). */
export function viewerIsLocal(headers: Headers): boolean {
  return headers.get(VIEWER_HEADER) === "local";
}

/** The submit page's address for a phone, with the access token. Null for a viewer that is not this computer, or with no network address. */
export function phoneLink(opts: { local: boolean; lanHost: string | null; port: number; token: string; course: string; n: number }): string | null {
  if (!opts.local || !opts.lanHost) return null;
  return `http://${opts.lanHost}:${opts.port}/c/${encodeURIComponent(opts.course)}/m/${opts.n}/submit?t=${opts.token}`;
}
