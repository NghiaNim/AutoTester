import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  COURSE_FULL,
  COURSE_LIMIT_BYTES,
  COURSE_MIME,
  CONFIRM_DELETE,
  FILE_TOO_BIG,
  KindSchema,
  TYPES,
  checkCourseBytes,
  declaredCourseType,
  originalNameProblem,
  DeleteOptions,
  FILE_LIMIT_BYTES,
  JOB_RUNNING,
  NameOptions,
  READ_ALREADY,
  RemoveFileOptions,
  displayName,
  kindsOf,
  prepProblem,
  serverFileName,
} from "@/lib/app/course-files";
import type { CourseFilesView } from "@/lib/app/course-files";
import type { CoursePage } from "@/lib/app/course-page";
import type { CourseOverview, CourseSummary, MockStatus, MockSummary } from "@/lib/app/courses";
import type { Job, JobKind } from "@/lib/app/jobs";
import { MOCK_FILES, mockFileResponse, mockNumberFromParam } from "@/lib/app/mock";
import type { MockPage } from "@/lib/app/mock";
import {
  ConfirmOptions,
  MIME,
  NoOptions,
  PDF_REFUSED,
  ReadOrGrade,
  RemoveOptions,
  SERVER_NAME,
  STALE,
  UPLOAD_LIMIT_BYTES,
  applyEdits,
  checklistFrom,
  decodeProblem,
  isImage,
  readJsonBody,
  reviewItemsFrom,
  setOf,
  sniffType,
  timingFrom,
  unsure,
} from "@/lib/app/submit";
import type { Checklist, Ext, ReportPage, ReviewPage, SubmitPage, UploadEntry } from "@/lib/app/submit";
import type { CourseStore, SpendCap } from "@/lib/app/store/types";
import { identifyPages } from "@/lib/pipeline/read-submission";
import type { InputFile } from "@/lib/pipeline";
import { CourseSchema } from "@/lib/study/course";
import type { Course as CourseJson } from "@/lib/study/course";
import { MaterialTopicSchema, ReadingSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import type { ReadingSet } from "@/lib/schemas";
import type { Attempt, AttemptStore } from "@/lib/timer/store";
import { markTimeUp, remainingMs, stampUpload, startAttempt } from "@/lib/timer/timer";
import { Result, err, ok } from "@/lib/utils/result";

/**
 * What the hosted store runs on, for one request. Reads go through the user's own client, so row-level security and the
 * Storage policies decide what they can see. The service client is used only for what users cannot write (jobs and
 * attempts rows, and every Storage object: users may only read the bucket), and only after the session is checked and
 * the course is checked to belong to the signed-in user.
 */
export type HostedContext = {
  /** The signed-in user's id from the request's session; null without one (401). Throws when the session cannot be checked (503). */
  getUser(): Promise<string | null>;
  /** A client acting as the signed-in user. */
  userDb(): SupabaseClient;
  /** The service-role client (server only). */
  serviceDb(): SupabaseClient;
  /** USER_SPEND_CAP_USD: the most one user may spend in all. */
  userCapUsd: number;
  /** JOB_SPEND_CAP_USD: the most one job may spend. */
  jobCapUsd: number;
  now?: () => Date;
};

const BUCKET = "courses";
const PAGE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Smallest budget the worker starts a job with (worker/run-job.ts). */
const MIN_JOB_USD = 0.05;

const NO_COURSE = "No such course.";
const NO_MOCK = "No such mock.";
const BUSY = "A job is already running on this course. Wait for it to finish.";
const AUTH_DOWN = "Your sign-in could not be checked just now. Try again in a moment.";

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failure = (error: string, status: number) => json({ error }, status);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cents = (usd: number) => Math.floor(usd * 100 + 1e-9) / 100;
const usd = (v: number) => `$${v.toFixed(2)}`;
const encode = (v: unknown) => new TextEncoder().encode(JSON.stringify(v, null, 2) + "\n");

type Row = Record<string, unknown>;
/** Storage's answer for a name that is taken. */
const exists = (error: { message: string }) => {
  const status = String((error as { statusCode?: unknown; status?: unknown }).statusCode ?? (error as { status?: unknown }).status ?? "");
  return status === "409" || /already exists|duplicate/i.test(error.message);
};
type Item = { folder: boolean; updated_at: string | null; size: number | null };

/** One user's course folder in the `courses` bucket (`<user>/<course>/`), read and written with the user's own client. */
class CourseFiles {
  /**
   * `db` reads as the user (the Storage select policy applies). Users have no write policy on the bucket, so every write
   * goes through `write` (the service client); callers have already checked the session and that the course is the
   * user's, and each write is checked here to stay inside `<uid>/`.
   */
  constructor(private readonly db: SupabaseClient, readonly prefix: string, private readonly write: () => SupabaseClient) {}

  private bucket() {
    return this.db.storage.from(BUCKET);
  }

  /** The service client's bucket, for a write to these full object names (each must stay under this user's folder). */
  private writer(...names: string[]) {
    const owner = this.prefix.slice(0, this.prefix.indexOf("/") + 1);
    for (const name of names) {
      const rest = name.startsWith(owner) ? name.slice(owner.length) : null;
      if (owner.length < 2 || rest === null || !insideCourse(rest)) throw new Error(`Refused to write ${name}: it is outside your folder.`);
    }
    return this.write().storage.from(BUCKET);
  }

  /** The entries of one folder (`rel` "" or ending in "/"), by name. */
  async list(rel: string): Promise<Map<string, Item>> {
    const out = new Map<string, Item>();
    const folder = (this.prefix + rel).replace(/\/+$/, "");
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await this.bucket().list(folder, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`Could not list ${rel || "the course"}: ${error.message}`);
      for (const item of data ?? []) {
        const size = Number((item.metadata as { size?: unknown } | null)?.size);
        out.set(item.name, { folder: item.id === null, updated_at: item.updated_at ?? null, size: Number.isFinite(size) ? size : null });
      }
      if (!data || data.length < PAGE) return out;
    }
  }

  /** Every object below the course folder, as names relative to it (folders are walked, a page at a time). */
  async walk(rel = ""): Promise<string[]> {
    const out: string[] = [];
    for (const [name, item] of await this.list(rel)) {
      if (item.folder) out.push(...(await this.walk(`${rel}${name}/`)));
      else out.push(rel + name);
    }
    return out;
  }

  async removeMany(rels: string[]): Promise<void> {
    for (let i = 0; i < rels.length; i += 100) {
      const names = rels.slice(i, i + 100).map((r) => this.prefix + r);
      const { error } = await this.writer(...names).remove(names);
      if (error) throw new Error(error.message);
    }
  }

  async bytes(rel: string): Promise<Uint8Array | null> {
    const { data, error } = await this.bucket().download(this.prefix + rel);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  }

  async json(rel: string): Promise<unknown | undefined> {
    const bytes = await this.bytes(rel);
    if (!bytes) return undefined;
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return undefined;
    }
  }

  /** Writes one object; with `upsert` false an existing object is never replaced ("exists"). */
  async put(rel: string, bytes: Uint8Array, contentType: string, upsert: boolean): Promise<"saved" | "exists"> {
    const { error } = await this.writer(this.prefix + rel).upload(this.prefix + rel, bytes, { upsert, contentType });
    if (!error) return "saved";
    if (!upsert && exists(error)) return "exists";
    throw new Error(error.message);
  }

  /** Moves one object of this folder to `to` (a full object name); Storage never moves onto an existing object ("exists"). */
  async moveTo(rel: string, to: string): Promise<"saved" | "exists"> {
    const { error } = await this.writer(this.prefix + rel, to).move(this.prefix + rel, to);
    if (!error) return "saved";
    if (exists(error)) return "exists";
    throw new Error(error.message);
  }

  /** A signed URL the browser PUTs one object to, without a session (Storage: valid 2 hours, never replaces an object). */
  async signUpload(rel: string): Promise<string> {
    const { data, error } = await this.writer(this.prefix + rel).createSignedUploadUrl(this.prefix + rel);
    if (error || !data) throw new Error(`The upload could not be prepared: ${error?.message ?? "no URL came back"}`);
    return data.signedUrl;
  }

  async remove(rel: string): Promise<void> {
    const { error } = await this.writer(this.prefix + rel).remove([this.prefix + rel]);
    if (error) throw new Error(error.message);
  }
}

type Course = { id: string; name: string; files: CourseFiles };
/** A mock folder that exists: `dir` is `study/mock-<n>/`, `items` its listing. */
type Mock = { n: number; dir: string; items: Map<string, Item> };
/** The photos in `uploads/`, listed from Storage, and the folder listing itself. */
type Uploads = { entries: UploadEntry[]; items: Map<string, Item> };

const SummaryFacts = z.object({ time_limit_minutes: z.number(), total_points: z.number() });
const ExamFacts = z.object({ id: z.string().min(1), title: z.string().optional(), time_limit_minutes: z.number().positive() });
const GradeFacts = z.object({ total_points: z.number(), max_points: z.number() });
const PageCount = z.object({ layout_manifest: z.object({ page_count: z.number().int().positive() }) });
const ReadSetSchema = z.object({ files: z.array(z.string()) });
const StartOptions = z.object({ factor: z.union([z.literal(1), z.literal(1.25), z.literal(1.5), z.literal(2)]).optional() }).strict();
const PrepOptions = z.object({}).strict();
/** The worker's limits for an exam job (worker/run-job.ts), checked here so a bad request never becomes a failed job. */
const MockOptions = z.object({ questions: z.number().int().min(1).max(200).optional(), minutes: z.number().int().positive().max(600).optional() }).strict();
/**
 * Browser uploads go straight to Storage (a Vercel function takes at most ~4.5 MB per request), in three steps:
 * sign (the server checks the request and picks the object name), the browser's PUT, finish (the server checks the stored
 * object itself, then moves it into place, or deletes it). Until finished, an upload lives at
 * `<uid>/pending/<course>/<upload id>/<leaf>`: outside the course folder, so it is never listed as a course file or a
 * photo, and the worker (which mirrors only `<uid>/<course>/`) never sees it.
 */
const PENDING_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_PENDING = 10;
const MAX_COURSES = 50;
/** A pending course file: the server-made name, its type as declared at sign (finish keeps the type the bytes have). */
const FILE_LEAF = /^(exam|lecture)-[a-z0-9-]+\.(pdf|docx|pptx|png|jpg)$/;
/** A pending answer photo for mock n. */
const PHOTO_LEAF = /^photo-(\d{1,4})\.(jpg|png|heic)$/;
const SignFileOptions = z.object({ name: z.string().max(1000), size: z.number().int().nonnegative(), kind: KindSchema }).strict();
const SignPhotoOptions = z.object({ name: z.string().max(1000).optional(), size: z.number().int().nonnegative(), type: z.string().max(200).optional() }).strict();
const FinishOptions = z.object({ id: z.string().max(100) }).strict();
const PHOTO_TYPES: Record<string, Ext> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/heic": "heic", "image/heif": "heic", "application/pdf": "pdf" };
const PHOTO_EXT: Record<string, Ext> = { jpg: "jpg", jpeg: "jpg", png: "png", heic: "heic", heif: "heic", pdf: "pdf" };
const MOVED = "Uploads now go straight to storage. Reload the page and try again.";
const PHOTO_TOO_BIG = "That file is over 25 MB. Upload a smaller photo.";
const NO_UPLOAD = "No such upload. Add the file again.";

/** A server-made upload name: `<ms timestamp>-<index>.<type>` (SERVER_NAME), with its parts. */
const NAME_PARTS = /^(\d{13})-(\d{1,4})\.(jpg|png|heic|pdf)$/;

const isFile = (items: Map<string, Item>, name: string) => items.has(name) && !items.get(name)!.folder;
/** A name relative to a course folder that stays inside it: no empty, `.` or `..` segment, no backslash or NUL. */
const insideCourse = (rel: string) => !/[\\\0]/.test(rel) && rel.split("/").every((p) => p !== "" && p !== "." && p !== "..");
const inputN = (row: Row) => {
  const n = (row.input as { n?: unknown } | null)?.n;
  return typeof n === "number" ? n : undefined;
};
const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
const iso = (v: unknown) => new Date(time(v)).toISOString();

/** A jobs row as the screens' Job. A queued job shows as running: the worker picks it up shortly. */
function toJob(row: Row): Job {
  const n = inputN(row);
  const status = row.status === "queued" ? "running" : (row.status as Job["status"]);
  return {
    id: String(row.id),
    kind: row.kind as JobKind,
    ...(n !== undefined ? { n } : {}),
    status,
    started_at: String(row.created_at),
    finished_at: typeof row.finished_at === "string" ? row.finished_at : null,
    lines: Array.isArray(row.lines) ? row.lines.map(String) : [],
    error: typeof row.error === "string" ? row.error : null,
    spent_usd: Number(row.spent_usd ?? 0),
    cap_usd: row.cap_usd === null || row.cap_usd === undefined ? null : Number(row.cap_usd),
  };
}

/** An attempts row as the timer's Attempt: the row keeps its own exam id, minutes and extra-time factor. */
function toAttempt(row: Row, n: number): Attempt {
  return {
    id: `mock-${n}`,
    exam_id: String(row.exam_id),
    minutes: Number(row.minutes),
    extra_time_factor: Number(row.extra_time_factor),
    started_at: iso(row.started_at),
    deadline: iso(row.deadline),
    time_up_at: typeof row.time_up_at === "string" ? iso(row.time_up_at) : null,
  };
}

/**
 * The attempt of one mock in the `attempts` table. Read as the user; written with the service client (users have no
 * write grant). Creating never replaces an attempt (insert … on conflict do nothing, then read back), and the time-up
 * mark is a compare-and-set on `time_up_at is null`, so exactly one caller wins across all servers.
 */
class SupabaseAttemptStore implements AttemptStore {
  readonly id: string;
  constructor(
    private readonly read: SupabaseClient,
    private readonly write: () => SupabaseClient,
    private readonly key: { user_id: string; course_id: string; mock_n: number },
  ) {
    this.id = `mock-${key.mock_n}`;
  }

  private async row(db: SupabaseClient): Promise<Row | null> {
    const { data, error } = await db.from("attempts").select("*").eq("course_id", this.key.course_id).eq("mock_n", this.key.mock_n).eq("user_id", this.key.user_id).maybeSingle();
    if (error) throw new Error(`Could not read the attempt: ${error.message}`);
    return (data as Row | null) ?? null;
  }

  async create(input: Omit<Attempt, "id" | "time_up_at">): Promise<Attempt> {
    const db = this.write();
    const { error } = await db
      .from("attempts")
      .upsert(
        { ...this.key, exam_id: input.exam_id, minutes: input.minutes, extra_time_factor: input.extra_time_factor, started_at: input.started_at, deadline: input.deadline },
        { onConflict: "course_id,mock_n", ignoreDuplicates: true },
      );
    if (error) throw new Error(`Could not save the attempt: ${error.message}`);
    const row = await this.row(db);
    if (!row) throw new Error("The attempt was not saved.");
    return toAttempt(row, this.key.mock_n);
  }

  async get(id: string): Promise<Attempt | null> {
    if (id !== this.id) return null;
    const row = await this.row(this.read);
    return row ? toAttempt(row, this.key.mock_n) : null;
  }

  async setTimeUpOnce(id: string, at: string): Promise<boolean> {
    if (id !== this.id) return false;
    const { data, error } = await this.write()
      .from("attempts")
      .update({ time_up_at: at })
      .eq("course_id", this.key.course_id)
      .eq("mock_n", this.key.mock_n)
      .eq("user_id", this.key.user_id)
      .is("time_up_at", null)
      .select("mock_n");
    if (error) throw new Error(`Could not mark time up: ${error.message}`);
    return Array.isArray(data) && data.length === 1;
  }
}

/** A post another site could have made from the user's browser: a cross-site fetch, or an Origin that is not this host. */
function crossSite(request: Request): Response | null {
  if (request.headers.get("sec-fetch-site") === "cross-site") return failure("Start paid steps from the app's own page.", 403);
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  const host = request.headers.get("host") ?? new URL(request.url).host;
  let from: string | null = null;
  try {
    from = new URL(origin).host;
  } catch {
    from = null;
  }
  return from === host ? null : failure("Start paid steps from the app's own page.", 403);
}

function untrustedPost(request: Request): Response | null {
  const foreign = crossSite(request);
  if (foreign) return foreign;
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return failure("Send the options as JSON.", 415);
  return null;
}

class HostedStore implements CourseStore {
  readonly mode = "hosted" as const;
  private checked: Promise<{ uid: string | null } | { down: string }> | null = null;

  constructor(private readonly ctx: HostedContext) {}

  private now(): Date {
    return this.ctx.now ? this.ctx.now() : new Date();
  }

  // ---------- the session: checked first, once per request ----------

  private session(): Promise<{ uid: string | null } | { down: string }> {
    return (this.checked ??= this.ctx.getUser().then(
      (uid) => ({ uid }),
      (e: unknown) => ({ down: message(e) }),
    ));
  }

  /** For a route: the user id, or 401 without a session, or 503 when the session could not be checked. */
  private async routeUser(): Promise<string | Response> {
    const s = await this.session();
    if ("down" in s) return failure(AUTH_DOWN, 503);
    return s.uid ?? failure("Sign in first.", 401);
  }

  /** For a screen: the user id or null; a session that could not be checked is an error the screen shows. */
  private async pageUser(): Promise<string | null> {
    const s = await this.session();
    if ("down" in s) throw new Error(`${AUTH_DOWN} (${s.down})`);
    return s.uid;
  }

  // ---------- lookups (always as the user) ----------

  /** The signed-in user's course: read with the user's client (RLS) and an explicit owner filter; null for anyone else's. */
  private async course(uid: string, id: string): Promise<Course | null> {
    if (!UUID.test(id)) return null;
    const db = this.ctx.userDb();
    const { data, error } = await db.from("courses").select("id, name, user_id").eq("id", id).eq("user_id", uid).maybeSingle();
    const row = data as Row | null;
    if (error || !row || row.user_id !== uid) return null;
    return { id, name: String(row.name), files: new CourseFiles(db, `${uid}/${id}/`, () => this.ctx.serviceDb()) };
  }

  private async mock(c: Course, rawN: string): Promise<Mock | null> {
    const n = mockNumberFromParam(rawN);
    if (n === null) return null;
    const dir = `study/mock-${n}/`;
    const items = await c.files.list(dir);
    return items.size === 0 ? null : { n, dir, items };
  }

  private async pageMock(course: string, rawN: string): Promise<{ uid: string; c: Course; m: Mock } | null> {
    const uid = await this.pageUser();
    if (!uid) return null;
    const c = await this.course(uid, course);
    const m = c ? await this.mock(c, rawN) : null;
    return c && m ? { uid, c, m } : null;
  }

  /** The mocks in `study/` that have an exam.json, in order. */
  private async mocks(c: Course, study: Map<string, Item>): Promise<Mock[]> {
    const ns = [...study]
      .filter(([, item]) => item.folder)
      .map(([name]) => /^mock-(\d+)$/.exec(name)?.[1])
      .filter((n): n is string => n !== undefined)
      .map(Number)
      .sort((a, b) => a - b);
    const out: Mock[] = [];
    for (const n of ns) {
      const dir = `study/mock-${n}/`;
      const items = await c.files.list(dir);
      if (isFile(items, "exam.json")) out.push({ n, dir, items });
    }
    return out;
  }

  private async gradeFacts(c: Course, m: Mock): Promise<z.infer<typeof GradeFacts> | null> {
    if (!isFile(m.items, "grade.json")) return null;
    const parsed = GradeFacts.safeParse(await c.files.json(m.dir + "grade.json"));
    return parsed.success ? parsed.data : null;
  }

  private async examFacts(c: Course, m: Mock): Promise<z.infer<typeof ExamFacts> | null> {
    const parsed = ExamFacts.safeParse(await c.files.json(m.dir + "exam.json"));
    return parsed.success ? parsed.data : null;
  }

  private async exam(c: Course, m: Mock) {
    const parsed = RenderedExamSchema.safeParse(await c.files.json(m.dir + "exam.json"));
    return parsed.success ? parsed.data : null;
  }

  private async readings(c: Course, m: Mock): Promise<ReadingSet | null> {
    if (!isFile(m.items, "readings.json")) return null;
    const parsed = ReadingSetSchema.safeParse(await c.files.json(m.dir + "readings.json"));
    return parsed.success ? parsed.data : null;
  }

  private attempts(uid: string, c: Course, m: Mock): SupabaseAttemptStore {
    return new SupabaseAttemptStore(this.ctx.userDb(), () => this.ctx.serviceDb(), { user_id: uid, course_id: c.id, mock_n: m.n });
  }

  private async attemptRows(uid: string, c: Course): Promise<Map<number, Row>> {
    const { data } = await this.ctx.userDb().from("attempts").select("*").eq("course_id", c.id).eq("user_id", uid);
    return new Map(((data as Row[] | null) ?? []).map((r) => [Number(r.mock_n), r]));
  }

  private async attempt(uid: string, c: Course, m: Mock): Promise<Attempt | null> {
    try {
      return await this.attempts(uid, c, m).get(`mock-${m.n}`);
    } catch {
      return null;
    }
  }

  /** The course's newest job (as the user: the select policy shows only theirs). */
  private async latestJob(uid: string, c: Course): Promise<Job | null> {
    const { data } = await this.ctx.userDb().from("jobs").select("*").eq("course_id", c.id).eq("user_id", uid).order("created_at", { ascending: false }).limit(1);
    const row = ((data as Row[] | null) ?? [])[0];
    return row ? toJob(row) : null;
  }

  /** The newest finished job of these kinds for mock `n`. */
  private async lastDone(uid: string, c: Course, n: number, kinds: JobKind[]): Promise<Row | null> {
    const { data } = await this.ctx
      .userDb()
      .from("jobs")
      .select("*")
      .eq("course_id", c.id)
      .eq("user_id", uid)
      .eq("status", "done")
      .in("kind", kinds)
      .eq("input->>n", String(n))
      .order("created_at", { ascending: false })
      .limit(1);
    return ((data as Row[] | null) ?? [])[0] ?? null;
  }

  /** A queued or running job on the course, if any. */
  private async activeJob(db: SupabaseClient, uid: string, c: Course): Promise<boolean> {
    const { data, error } = await db.from("jobs").select("id").eq("user_id", uid).eq("course_id", c.id).in("status", ["queued", "running"]).limit(1);
    if (error) throw new Error(`Could not check the course's jobs: ${error.message}`);
    return ((data as Row[] | null) ?? []).length > 0;
  }

  /**
   * The photos in `uploads/`, listed from Storage (the folder the worker reads; there is no index). Time and type come
   * from the server-made name, the size from Storage, and the lateness from the attempt's deadline.
   */
  private async uploads(uid: string, c: Course, m: Mock): Promise<Uploads> {
    const items = await c.files.list(m.dir + "uploads/");
    const named = [...items]
      .filter(([name, item]) => !item.folder && SERVER_NAME.test(name))
      .map(([name, item]) => {
        const [, ms, i, type] = NAME_PARTS.exec(name)!;
        return { name, ms: Number(ms), i: Number(i), type: type as Ext, size: item.size ?? 0 };
      })
      .sort((a, b) => a.ms - b.ms || a.i - b.i);
    const attempt = named.length > 0 ? await this.attempt(uid, c, m) : null;
    const entries = named.map((u): UploadEntry => {
      const at = new Date(u.ms);
      return { file: u.name, type: u.type, size: u.size, uploaded_at: at.toISOString(), minutes_late: attempt ? stampUpload(attempt, at).minutes_late : null };
    });
    return { entries, items };
  }

  private async photos(c: Course, m: Mock, uploads: UploadEntry[]): Promise<InputFile[]> {
    const out: InputFile[] = [];
    for (const u of uploads.filter(isImage)) {
      const bytes = await c.files.bytes(m.dir + "uploads/" + u.file);
      if (!bytes) throw new Error(`The photo ${u.file} could not be fetched.`);
      out.push({ name: u.file, mime: MIME[u.type], bytes });
    }
    return out;
  }

  /** The free page checklist: exam.json and the photos fetched as the user, page codes read here (no model). */
  private async checklist(c: Course, m: Mock, uploads: UploadEntry[]): Promise<Checklist> {
    const raw = await c.files.json(m.dir + "exam.json");
    const count = PageCount.safeParse(raw);
    const expected = count.success ? count.data.layout_manifest.page_count : null;
    if (!uploads.some(isImage)) return checklistFrom(expected, uploads, null);
    const exam = RenderedExamSchema.safeParse(raw);
    let checked: Awaited<ReturnType<typeof identifyPages>>;
    if (!exam.success) checked = err(`mock ${m.n}'s exam.json is unreadable.`, 422);
    else {
      try {
        checked = await identifyPages(exam.data, await this.photos(c, m, uploads));
      } catch (e) {
        checked = err(message(e), 502);
      }
    }
    return checklistFrom(expected, uploads, checked);
  }

  /**
   * True when readings.json exists but was not read from exactly the photos uploaded now. The worker records the photos
   * a successful read used in uploads/read-set.json, compared as the local app does. Without that file, the readings
   * are stale when a photo was uploaded after the last finished read or grade of this mock started (or there is none).
   */
  private async stale(uid: string, c: Course, m: Mock, uploads: Uploads): Promise<boolean> {
    if (!isFile(m.items, "readings.json")) return false;
    if (isFile(uploads.items, "read-set.json")) {
      const parsed = ReadSetSchema.safeParse(await c.files.json(m.dir + "uploads/read-set.json"));
      if (!parsed.success) return true;
      const now = setOf(uploads.entries);
      const read = [...parsed.data.files].sort();
      return now.length !== read.length || now.some((f, i) => f !== read[i]);
    }
    const ref = await this.lastDone(uid, c, m.n, ["read", "grade"]);
    if (!ref) return true;
    return uploads.entries.some((u) => time(u.uploaded_at) > time(ref.created_at));
  }

  private async summary(c: Course, m: Mock, attempt: Row | null): Promise<MockSummary> {
    const hasKey = isFile(m.items, "key.pdf");
    const bad = (msg: string): MockSummary => ({ n: m.n, status: "error", minutes: 0, total_points: 0, result: null, has_key_pdf: hasKey, message: msg });
    const exam = SummaryFacts.safeParse(await c.files.json(m.dir + "exam.json"));
    if (!exam.success) return bad("exam.json is unreadable");
    let result: { total: number; max: number } | null = null;
    if (isFile(m.items, "grade.json")) {
      const grade = await this.gradeFacts(c, m);
      if (!grade) return bad("grade.json is unreadable");
      result = { total: grade.total_points, max: grade.max_points };
    }
    let status: MockStatus = "ready";
    if (attempt) status = attempt.time_up_at ? "time_up" : "sitting";
    if (m.items.get("uploads")?.folder) {
      const names = [...(await c.files.list(m.dir + "uploads/")).keys()];
      if (names.some((name) => SERVER_NAME.test(name))) status = "submitted";
    }
    if (isFile(m.items, "readings.json")) status = "read";
    if (result) status = "graded";
    return { n: m.n, status, minutes: exam.data.time_limit_minutes, total_points: exam.data.total_points, result, has_key_pdf: hasKey };
  }

  private async overview(uid: string, c: Course, study: Map<string, Item>, mocks: Mock[]): Promise<CourseOverview | null> {
    const style = StyleProfileSchema.safeParse(await c.files.json("study/style.json"));
    const materials = z.object({ topics: z.array(MaterialTopicSchema) }).safeParse(await c.files.json("study/materials.json"));
    if (!isFile(study, "style.json") || !style.success || !materials.success) return null;
    const rows = await this.attemptRows(uid, c);
    const summaries: MockSummary[] = [];
    for (const m of mocks) summaries.push(await this.summary(c, m, rows.get(m.n) ?? null));
    const topics = materials.data.topics.filter((t) => !t.excluded).map((t) => ({ id: t.id, title: t.name, weight: t.weight }));
    return { style: style.data, topics, mocks: summaries };
  }

  /** prep has finished: course.json, the past questions, style and materials are all there and readable. */
  private async readyForMocks(uid: string, c: Course): Promise<{ ready: boolean; overview: CourseOverview | null }> {
    const study = await c.files.list("study/");
    const top = await c.files.list("");
    const mocks = await this.mocks(c, study);
    const overview = await this.overview(uid, c, study, mocks);
    return { ready: overview !== null && isFile(top, "course.json") && isFile(study, "past-questions.json"), overview };
  }

  private async spent(db: SupabaseClient, uid: string): Promise<number> {
    const { data, error } = await db.from("spend").select("total_usd").eq("user_id", uid).maybeSingle();
    if (error) throw new Error(`Could not read your spend: ${error.message}`);
    return data ? Number((data as Row).total_usd) : 0;
  }

  // ---------- paid jobs: a jobs row the worker runs ----------

  /**
   * Queues a job: one at a time per course (checked here, and enforced by the jobs_one_active_per_course index when two
   * starts race), with a budget of the job cap or what is left of the user's cap, whichever is less (the worker reserves
   * it against the cap atomically before spending). Written with the service client; callers have checked that the
   * course is the user's.
   */
  private async startJob(uid: string, c: Course, kind: JobKind, input: Record<string, unknown>): Promise<Response> {
    const service = this.ctx.serviceDb();
    let spent: number;
    try {
      if (await this.activeJob(service, uid, c)) return failure(BUSY, 409);
      spent = await this.spent(service, uid);
    } catch (e) {
      return failure(message(e), 500);
    }
    const budget = cents(Math.min(this.ctx.jobCapUsd, this.ctx.userCapUsd - spent));
    if (budget < MIN_JOB_USD) return failure(`Spend cap reached: ${usd(spent)} of your ${usd(this.ctx.userCapUsd)} spend cap is used, so no paid step can start.`, 409);
    const { data, error } = await service.from("jobs").insert({ user_id: uid, course_id: c.id, kind, input, cap_usd: budget, status: "queued" }).select("id").single();
    if (error?.code === "23505") return failure(BUSY, 409);
    if (error || !data) return failure(`Could not start the job: ${error?.message ?? "no row came back"}`, 500);
    return json({ id: String((data as Row).id) }, 202);
  }

  private async startGrade(uid: string, c: Course, m: Mock, uploads: UploadEntry[]): Promise<Response> {
    const timing = timingFrom(await this.attempt(uid, c, m), uploads);
    return this.startJob(uid, c, "grade", { n: m.n, timing });
  }

  // ---------- screens ----------

  async listCourses(): Promise<CourseSummary[] | null> {
    const uid = await this.pageUser();
    if (!uid) return null;
    const db = this.ctx.userDb();
    const { data, error } = await db.from("courses").select("id, name, user_id").eq("user_id", uid).order("name", { ascending: true });
    if (error) throw new Error(`Could not list your courses: ${error.message}`);
    const out: CourseSummary[] = [];
    for (const row of (data as Row[] | null) ?? []) {
      const id = String(row.id);
      if (row.user_id !== uid || !UUID.test(id)) continue;
      const c: Course = { id, name: String(row.name), files: new CourseFiles(db, `${uid}/${id}/`, () => this.ctx.serviceDb()) };
      const study = await c.files.list("study/");
      const mocks = await this.mocks(c, study);
      let last: CourseSummary["last_result"] = null;
      for (const m of [...mocks].reverse()) {
        const grade = await this.gradeFacts(c, m);
        if (grade) {
          last = { mock: m.n, total: grade.total_points, max: grade.max_points };
          break;
        }
      }
      out.push({ id, name: c.name, prepared: isFile(study, "style.json") && isFile(study, "materials.json"), mocks: mocks.length, last_result: last });
    }
    return out;
  }

  async coursePage(course: string): Promise<CoursePage | null> {
    const uid = await this.pageUser();
    if (!uid) return null;
    const c = await this.course(uid, course);
    if (!c) return null;
    const { ready, overview } = await this.readyForMocks(uid, c);
    const job = await this.latestJob(uid, c);
    return {
      id: c.id,
      name: c.name,
      overview,
      actions: ready ? ["make_mock"] : ["prep"],
      cap: await this.spendCap(),
      job,
      being_made: job !== null && job.kind === "exam" && job.status === "running",
    };
  }

  async mockPage(course: string, rawN: string): Promise<MockPage | null> {
    const found = await this.pageMock(course, rawN);
    if (!found) return null;
    const { uid, c, m } = found;
    const rows = await this.attemptRows(uid, c);
    const row = rows.get(m.n) ?? null;
    const summary = await this.summary(c, m, row);
    const graded = isFile(m.items, "grade.json");
    return {
      course: c.id,
      course_name: c.name,
      n: m.n,
      title: (await this.examFacts(c, m))?.title ?? null,
      summary,
      attempt: row ? toAttempt(row, m.n) : null,
      key: graded && isFile(m.items, "key.pdf"),
      report: graded && isFile(m.items, "report.html"),
    };
  }

  async submitPage(course: string, rawN: string): Promise<SubmitPage | null> {
    const found = await this.pageMock(course, rawN);
    if (!found) return null;
    const { uid, c, m } = found;
    const exam = await this.exam(c, m);
    let checklist: Checklist;
    let uploads: Uploads = { entries: [], items: new Map() };
    try {
      uploads = await this.uploads(uid, c, m);
      checklist = await this.checklist(c, m, uploads.entries);
    } catch (e) {
      checklist = { expected_pages: exam?.layout_manifest.page_count ?? null, found: [], missing: [], duplicate: [], foreign: [], photos: [], error: message(e) };
    }
    const readings = await this.readings(c, m);
    const graded = (await this.gradeFacts(c, m)) !== null;
    // Graded from the current readings: readings.json was last written no later than the grade job that finished
    // (that job writes it too); without such a job, compare the files' times as the local app does.
    const readingsAt = time(m.items.get("readings.json")?.updated_at);
    const doneGrade = graded && !Number.isNaN(readingsAt) ? await this.lastDone(uid, c, m.n, ["grade"]) : null;
    const current = Number.isNaN(readingsAt) || (doneGrade ? readingsAt <= time(doneGrade.finished_at) : time(m.items.get("grade.json")?.updated_at) >= readingsAt);
    return {
      course: c.id,
      n: m.n,
      title: exam?.title ?? null,
      checklist,
      read: readings ? { unsure: readings.readings.filter(unsure).length } : null,
      stale: await this.stale(uid, c, m, uploads),
      graded,
      graded_current: graded && current,
      job: ReadOrGrade(await this.latestJob(uid, c), m.n),
    };
  }

  async reviewPage(course: string, rawN: string): Promise<ReviewPage | null> {
    const found = await this.pageMock(course, rawN);
    if (!found) return null;
    const { uid, c, m } = found;
    const exam = await this.exam(c, m);
    const readings = await this.readings(c, m);
    let uploads: Uploads = { entries: [], items: new Map() };
    try {
      uploads = await this.uploads(uid, c, m);
    } catch {
      // the photos could not be listed: none are shown
    }
    const stale = await this.stale(uid, c, m, uploads);
    const base = { course: c.id, n: m.n, title: exam?.title ?? null, stale, graded: (await this.gradeFacts(c, m)) !== null, job: ReadOrGrade(await this.latestJob(uid, c), m.n) };
    if (!exam || !readings || stale) return { ...base, items: [] };
    return { ...base, items: await reviewItemsFrom(exam, readings, () => this.photos(c, m, uploads.entries)) };
  }

  async reportPage(course: string, rawN: string): Promise<ReportPage | null> {
    const found = await this.pageMock(course, rawN);
    if (!found) return null;
    const { c, m } = found;
    const grade = await this.gradeFacts(c, m);
    const graded = grade !== null;
    return {
      course: c.id,
      n: m.n,
      title: (await this.examFacts(c, m))?.title ?? null,
      graded,
      total: grade?.total_points ?? null,
      max: grade?.max_points ?? null,
      report: graded && isFile(m.items, "report.html"),
      key: graded && isFile(m.items, "key.pdf"),
    };
  }

  /** What one paid job may spend now: the job cap, or what is left of the user's cap if less. */
  async spendCap(): Promise<SpendCap> {
    const uid = await this.pageUser();
    if (!uid) return { error: "Sign in to use the paid steps." };
    let spent: number;
    try {
      spent = await this.spent(this.ctx.userDb(), uid);
    } catch (e) {
      return { error: message(e) };
    }
    const left = cents(Math.min(this.ctx.jobCapUsd, this.ctx.userCapUsd - spent));
    if (left < MIN_JOB_USD) return { error: `Spend cap reached: ${usd(spent)} of your ${usd(this.ctx.userCapUsd)} is used.` };
    return { usd: left };
  }

  // ---------- routes: each checks the session first, then the request, then the course ----------

  /** The session, then (for a post) the request checks, then the user's course: the response to send, or what was found. */
  private async routeCourse(course: string, check: Response | null = null): Promise<{ uid: string; c: Course } | Response> {
    const uid = await this.routeUser();
    if (uid instanceof Response) return uid;
    if (check) return check;
    const c = await this.course(uid, course);
    return c ? { uid, c } : failure(NO_COURSE, 404);
  }

  private async routeMock(course: string, rawN: string, check: Response | null = null): Promise<{ uid: string; c: Course; m: Mock } | Response> {
    const found = await this.routeCourse(course, check);
    if (found instanceof Response) return found;
    const m = await this.mock(found.c, rawN);
    return m ? { ...found, m } : failure(NO_MOCK, 404);
  }

  async prep(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const options = await readJsonBody(request, PrepOptions);
    if ("error" in options) return failure(options.error, 400);
    // Without a course.json, prep discovers the files by name; refuse before the paid job when it would find too few.
    // It also redoes every output then: course.json is missing on a new course, or because the files changed (a change
    // drops it), so outputs a partial earlier run left were made from other files.
    let redo: boolean;
    try {
      const top = await found.c.files.list("");
      redo = !isFile(top, "course.json");
      if (redo) {
        const problem = prepProblem([...top].filter(([, item]) => !item.folder).map(([name]) => name));
        if (problem) return failure(problem, 422);
      }
    } catch (e) {
      return failure(message(e), 500);
    }
    return this.startJob(found.uid, found.c, "prep", redo ? { redo: true } : {});
  }

  // ---------- the course itself: create, rename, delete, and its files ----------

  /** The course's own files: the top level of its folder, without course.json or hidden names. */
  private async ownFiles(c: Course): Promise<{ files: { name: string; size: number }[]; courseJson: boolean }> {
    const top = await c.files.list("");
    const files = [...top].filter(([name, item]) => !item.folder && name !== "course.json" && !name.startsWith(".")).map(([name, item]) => ({ name, size: item.size ?? 0 }));
    return { files: files.sort((a, b) => a.name.localeCompare(b.name)), courseJson: isFile(top, "course.json") };
  }

  private async courseJson(c: Course): Promise<CourseJson | null> {
    const parsed = CourseSchema.safeParse(await c.files.json("course.json"));
    return parsed.success ? parsed.data : null;
  }

  /** Why the files cannot change now: a job on the course, or it has been read. Null when they can. */
  private async filesLock(uid: string, c: Course): Promise<string | null> {
    if (await this.activeJob(this.ctx.userDb(), uid, c)) return JOB_RUNNING;
    if ((await this.readyForMocks(uid, c)).ready) return READ_ALREADY;
    return null;
  }

  /** Only the worker writes course.json (from prep's discovery), so a change to the files drops it and prep discovers again. */
  private async forgetDiscovery(c: Course, had: boolean): Promise<void> {
    if (had) await c.files.remove("course.json");
  }

  async courseFiles(course: string): Promise<CourseFilesView | null> {
    const uid = await this.pageUser();
    if (!uid) return null;
    const c = await this.course(uid, course);
    if (!c) return null;
    const { files } = await this.ownFiles(c);
    const locked = await this.filesLock(uid, c);
    return {
      files: kindsOf(files, await this.courseJson(c)),
      editable: locked === null,
      locked,
      total_bytes: files.reduce((t, f) => t + f.size, 0),
      limits: { file_bytes: FILE_LIMIT_BYTES, course_bytes: COURSE_LIMIT_BYTES },
    };
  }

  /** A courses row written as the user (RLS: user_id must be theirs). */
  async createCourse(request: Request): Promise<Response> {
    const uid = await this.routeUser();
    if (uid instanceof Response) return uid;
    const refused = untrustedPost(request);
    if (refused) return refused;
    const body = await readJsonBody(request, NameOptions);
    if ("error" in body) return failure(body.error, 400);
    const named = displayName(body.data.name);
    if ("error" in named) return failure(named.error, 400);
    const mine = await this.ctx.userDb().from("courses").select("id").eq("user_id", uid);
    if (mine.error) return failure(`Could not count your courses: ${mine.error.message}`, 500);
    if (((mine.data as Row[] | null) ?? []).length >= MAX_COURSES) return failure(`You have ${MAX_COURSES} courses, the most allowed. Delete one first.`, 409);
    const { data, error } = await this.ctx.userDb().from("courses").insert({ user_id: uid, name: named.name }).select("id").single();
    if (error || !data) return failure(`The course could not be made: ${error?.message ?? "no row came back"}`, 500);
    return json({ id: String((data as Row).id), name: named.name }, 201);
  }

  async renameCourse(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const body = await readJsonBody(request, NameOptions);
    if ("error" in body) return failure(body.error, 400);
    const named = displayName(body.data.name);
    if ("error" in named) return failure(named.error, 400);
    const { data, error } = await this.ctx.userDb().from("courses").update({ name: named.name }).eq("id", found.c.id).eq("user_id", found.uid).select("id");
    if (error) return failure(`The course could not be renamed: ${error.message}`, 500);
    if (!Array.isArray(data) || data.length !== 1) return failure(NO_COURSE, 404);
    return json({ id: found.c.id, name: named.name }, 200);
  }

  /**
   * After the confirm step and with no job on the course: removes every Storage object under `<uid>/<course>/` through
   * the Storage API, then the row (its jobs and attempts go with it). All as the user, so RLS and the Storage policies
   * apply. A failure part-way leaves the row, so pressing delete again finishes the job.
   */
  async deleteCourse(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c } = found;
    const body = await readJsonBody(request, DeleteOptions);
    if ("error" in body) return failure(body.error, 400);
    if (body.data.confirm?.trim().toLowerCase() !== CONFIRM_DELETE) return failure(`Type “${CONFIRM_DELETE}” to confirm.`, 400);
    try {
      if (await this.activeJob(this.ctx.userDb(), uid, c)) return failure(BUSY, 409);
      await c.files.removeMany((await c.files.walk()).filter(insideCourse));
      const pending = this.pending(uid, c);
      await pending.removeMany((await pending.walk()).filter(insideCourse));
      // A job started while the files were going: keep the row, so the user sees the job and deletes again after it.
      if (await this.activeJob(this.ctx.userDb(), uid, c)) return failure(BUSY, 409);
      const { error } = await this.ctx.userDb().from("courses").delete().eq("id", c.id).eq("user_id", uid);
      if (error) throw new Error(error.message);
    } catch (e) {
      return failure(`The course could not be deleted: ${message(e)}. Try again.`, 500);
    }
    return json({ deleted: true }, 200);
  }

  /** Hosted course files are added in three steps (signFile, the browser's PUT, finishFile); this multipart route is not used. */
  async addFile(): Promise<Response> {
    return failure(MOVED, 410);
  }

  // ---------- uploads straight to Storage: sign, the browser's PUT, finish ----------

  private pending(uid: string, c: Course): CourseFiles {
    return new CourseFiles(this.ctx.userDb(), `${uid}/pending/${c.id}/`, () => this.ctx.serviceDb());
  }

  /** Clears uploads signed over 3 hours ago and never finished, then refuses when too many are still open. */
  private async pendingRoom(p: CourseFiles): Promise<Response | null> {
    const now = this.now().getTime();
    let open = 0;
    for (const [id, item] of await p.list("")) {
      if (!item.folder) {
        await p.remove(id);
        continue;
      }
      const inside = await p.list(`${id}/`);
      const fresh = [...inside.values()].some((i) => now - time(i.updated_at) < PENDING_TTL_MS);
      if (fresh) open++;
      else await p.removeMany([...inside.keys()].map((name) => `${id}/${name}`).filter(insideCourse));
    }
    return open >= MAX_PENDING ? failure("Too many uploads are unfinished. Wait for them to finish, or reload the page.", 429) : null;
  }

  /** The one object a finished PUT left for upload `id`, if the browser uploaded it. */
  private async pendingObject(p: CourseFiles, id: string): Promise<{ rel: string; leaf: string; size: number } | null> {
    if (!UUID.test(id)) return null;
    const objects = [...(await p.list(`${id}/`))].filter(([, item]) => !item.folder);
    if (objects.length !== 1) return null;
    const [leaf, item] = objects[0];
    return { rel: `${id}/${leaf}`, leaf, size: item.size ?? 0 };
  }

  /** Step 1 for a course file: checks name, kind, declared type and size against the course, then signs a server-chosen path. */
  async signFile(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c } = found;
    const body = await readJsonBody(request, SignFileOptions);
    if ("error" in body) return failure(body.error, 400);
    const { name, size, kind } = body.data;
    const bad = originalNameProblem(name);
    if (bad) return failure(bad, 400);
    const type = declaredCourseType(name);
    if (!type) return failure(TYPES, 415);
    if (size === 0) return failure("That file is empty.", 400);
    if (size > FILE_LIMIT_BYTES) return failure(FILE_TOO_BIG, 413);
    try {
      const locked = await this.filesLock(uid, c);
      if (locked) return failure(locked, 409);
      const own = await this.ownFiles(c);
      if (own.files.reduce((t, f) => t + f.size, 0) + size > COURSE_LIMIT_BYTES) return failure(COURSE_FULL, 413);
      const p = this.pending(uid, c);
      const full = await this.pendingRoom(p);
      if (full) return full;
      const id = randomUUID();
      const url = await p.signUpload(`${id}/${serverFileName(kind, name, type, 1)}`);
      return json({ id, url, content_type: COURSE_MIME[type] }, 200);
    } catch (e) {
      return failure(message(e), 500);
    }
  }

  /**
   * Step 3 for a course file: everything is checked again from the stored object (its real size, its bytes, the course's
   * stored total), then it moves into the course folder under its server-made name (with the type its bytes have).
   * A bad object is deleted.
   */
  async finishFile(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c } = found;
    const body = await readJsonBody(request, FinishOptions);
    if ("error" in body) return failure(body.error, 400);
    const p = this.pending(uid, c);
    try {
      const obj = await this.pendingObject(p, body.data.id);
      if (!obj) return failure(NO_UPLOAD, 404);
      const drop = async (res: Response) => {
        await p.remove(obj.rel).catch(() => {});
        return res;
      };
      const leaf = FILE_LEAF.exec(obj.leaf);
      if (!leaf) return drop(failure(NO_UPLOAD, 404));
      const locked = await this.filesLock(uid, c);
      if (locked) return drop(failure(locked, 409));
      if (obj.size > FILE_LIMIT_BYTES) return drop(failure(FILE_TOO_BIG, 413));
      const own = await this.ownFiles(c);
      if (own.files.reduce((t, f) => t + f.size, 0) + obj.size > COURSE_LIMIT_BYTES) return drop(failure(COURSE_FULL, 413));
      const bytes = await p.bytes(obj.rel);
      if (!bytes) return failure(NO_UPLOAD, 404);
      if (bytes.length > FILE_LIMIT_BYTES) return drop(failure(FILE_TOO_BIG, 413));
      if (own.files.reduce((t, f) => t + f.size, 0) + bytes.length > COURSE_LIMIT_BYTES) return drop(failure(COURSE_FULL, 413));
      const type = await checkCourseBytes(bytes);
      if (type instanceof Response) return drop(type);
      const base = obj.leaf.replace(/\.[a-z]+$/, `.${type}`);
      for (let n = 1; n < 1000; n++) {
        const name = n === 1 ? base : base.replace(/\.([a-z]+)$/, `-${n}.$1`);
        if ((await p.moveTo(obj.rel, c.files.prefix + name)) === "saved") {
          // Two finishes at once each saw room for their own file: count again now both are in, and back this one out
          // if the course went over the cap (at worst both back out; never over).
          const after = await this.ownFiles(c);
          if (after.files.reduce((t, f) => t + f.size, 0) > COURSE_LIMIT_BYTES) {
            await c.files.remove(name);
            return failure(COURSE_FULL, 413);
          }
          await this.forgetDiscovery(c, own.courseJson);
          return json({ file: name }, 200);
        }
      }
      return drop(failure("Too many files have that name. Rename the file and add it again.", 409));
    } catch (e) {
      return failure(`The file could not be saved: ${message(e)}`, 500);
    }
  }

  /** Step 1 for an answer photo: checks the declared type and size, then signs a server-chosen path. */
  async signUpload(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, SignPhotoOptions);
    if ("error" in body) return failure(body.error, 400);
    const { size, name } = body.data;
    if (size === 0) return failure("That file is empty.", 400);
    if (size > UPLOAD_LIMIT_BYTES) return failure(PHOTO_TOO_BIG, 413);
    const mime = body.data.type?.toLowerCase().split(";")[0].trim() ?? "";
    const ext = /\.([a-z0-9]+)$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? "";
    const type = (Object.hasOwn(PHOTO_TYPES, mime) ? PHOTO_TYPES[mime] : undefined) ?? (Object.hasOwn(PHOTO_EXT, ext) ? PHOTO_EXT[ext] : undefined);
    if (type === "pdf") return failure(PDF_REFUSED, 415);
    if (!type) return failure("Upload a photo (JPEG, PNG or HEIC).", 415);
    try {
      const p = this.pending(uid, c);
      const full = await this.pendingRoom(p);
      if (full) return full;
      const id = randomUUID();
      const url = await p.signUpload(`${id}/photo-${m.n}.${type}`);
      return json({ id, url, content_type: MIME[type] }, 200);
    } catch (e) {
      return failure(message(e), 500);
    }
  }

  /**
   * Step 3 for an answer photo: the stored object's real size and bytes are checked (it must be a photo that opens), then
   * it moves to `uploads/` under a server-made name stamped now, so its lateness counts from when it arrived. A bad
   * object is deleted.
   */
  async finishUpload(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, FinishOptions);
    if ("error" in body) return failure(body.error, 400);
    const p = this.pending(uid, c);
    try {
      const obj = await this.pendingObject(p, body.data.id);
      if (!obj) return failure(NO_UPLOAD, 404);
      const drop = async (res: Response) => {
        await p.remove(obj.rel).catch(() => {});
        return res;
      };
      const leaf = PHOTO_LEAF.exec(obj.leaf);
      if (!leaf || Number(leaf[1]) !== m.n) return failure(NO_UPLOAD, 404);
      if (obj.size > UPLOAD_LIMIT_BYTES) return drop(failure(PHOTO_TOO_BIG, 413));
      const bytes = await p.bytes(obj.rel);
      if (!bytes) return failure(NO_UPLOAD, 404);
      if (bytes.length === 0) return drop(failure("That file is empty.", 400));
      if (bytes.length > UPLOAD_LIMIT_BYTES) return drop(failure(PHOTO_TOO_BIG, 413));
      const type = sniffType(bytes);
      if (type === "pdf") return drop(failure(PDF_REFUSED, 415));
      if (!type) return drop(failure("Upload a photo (JPEG, PNG or HEIC).", 415));
      const problem = await decodeProblem(bytes, type);
      if (problem) return drop(failure(problem, 415));
      const now = this.now();
      let saved: string | null = null;
      for (let i = 0; i < 10_000 && saved === null; i++) {
        const name = `${now.getTime()}-${i}.${type}`;
        if ((await p.moveTo(obj.rel, c.files.prefix + m.dir + "uploads/" + name)) === "saved") saved = name;
      }
      if (saved === null) return drop(failure("Too many uploads at once. Try again.", 409));
      const uploads = await this.uploads(uid, c, m);
      const entry = uploads.entries.find((u) => u.file === saved);
      return json({ upload: { file: saved, minutes_late: entry?.minutes_late ?? null }, checklist: await this.checklist(c, m, uploads.entries) }, 200);
    } catch (e) {
      return failure(`The photo could not be saved: ${message(e)}`, 500);
    }
  }

  /** Removes one listed file of the course (a single Storage delete). */
  async removeFile(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c } = found;
    const body = await readJsonBody(request, RemoveFileOptions);
    if ("error" in body) return failure(body.error, 400);
    try {
      const locked = await this.filesLock(uid, c);
      if (locked) return failure(locked, 409);
      const own = await this.ownFiles(c);
      const name = body.data.name;
      if (!insideCourse(name) || !own.files.some((f) => f.name === name)) return failure("No such file.", 404);
      await c.files.remove(name);
      await this.forgetDiscovery(c, own.courseJson);
      return json({ removed: name }, 200);
    } catch (e) {
      return failure(`The file could not be removed: ${message(e)}`, 500);
    }
  }

  async makeMock(request: Request, course: string): Promise<Response> {
    const found = await this.routeCourse(course, untrustedPost(request));
    if (found instanceof Response) return found;
    const options = await readJsonBody(request, MockOptions);
    if ("error" in options) return failure(options.error, 400);
    if (!(await this.readyForMocks(found.uid, found.c)).ready) return failure("This course has not been read yet. Press “Read my course” first.", 409);
    return this.startJob(found.uid, found.c, "exam", options.data);
  }

  async job(course: string, id: string): Promise<Response> {
    const found = await this.routeCourse(course);
    if (found instanceof Response) return found;
    if (!UUID.test(id)) return failure("No such job.", 404);
    const { data, error } = await this.ctx.userDb().from("jobs").select("*").eq("id", id).eq("course_id", found.c.id).eq("user_id", found.uid).maybeSingle();
    if (error || !data) return failure("No such job.", 404);
    return json(toJob(data as Row), 200);
  }

  async read(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, NoOptions);
    if ("error" in body) return failure(body.error, 400);
    let uploads: Uploads;
    try {
      uploads = await this.uploads(uid, c, m);
    } catch (e) {
      return failure(message(e), 409);
    }
    if (!uploads.entries.some(isImage)) return failure("Upload photos of your pages first.", 409);
    return this.startJob(uid, c, "read", { n: m.n });
  }

  async grade(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, NoOptions);
    if ("error" in body) return failure(body.error, 400);
    if (!(await this.readings(c, m))) return failure("Read your answers first.", 409);
    let uploads: Uploads;
    try {
      uploads = await this.uploads(uid, c, m);
    } catch (e) {
      return failure(message(e), 409);
    }
    if (await this.stale(uid, c, m, uploads)) return failure(STALE, 409);
    return this.startGrade(uid, c, m, uploads.entries);
  }

  async confirm(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, ConfirmOptions);
    if ("error" in body) return failure(body.error, 400);
    try {
      if (await this.activeJob(this.ctx.userDb(), uid, c)) return failure(BUSY, 409);
    } catch (e) {
      return failure(message(e), 500);
    }
    const readings = await this.readings(c, m);
    if (!readings) return failure("Read your answers first.", 409);
    let uploads: Uploads;
    try {
      uploads = await this.uploads(uid, c, m);
    } catch (e) {
      return failure(message(e), 409);
    }
    if (await this.stale(uid, c, m, uploads)) return failure(STALE, 409);
    const exam = await this.exam(c, m);
    if (!exam) return failure("This mock's exam.json is unreadable.", 409);
    const applied = applyEdits(readings, exam, body.data.readings);
    if ("error" in applied) return failure(applied.error, 400);
    const saved = await this.saveConfirmed(c, m, { ...readings, readings: applied.readings }, exam.id);
    if (saved.error !== null) return failure(saved.error, saved.status);
    return this.startGrade(uid, c, m, uploads.entries);
  }

  /**
   * saveConfirmedReadings for Storage: writes readings.json and drops its hash from study/.generated.json, so the
   * worker's grade treats it as the owner's own edit and does not read the photos again.
   */
  private async saveConfirmed(c: Course, m: Mock, readings: unknown, examId: string): Promise<Result<null>> {
    const parsed = ReadingSetSchema.safeParse(readings);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return err(`The readings are not valid: ${issue ? `${issue.path.join(".") || "(top level)"}: ${issue.message}` : "unreadable"}`, 422);
    }
    if (parsed.data.exam_id !== examId) return err(`These readings are for exam ${parsed.data.exam_id}, not mock ${m.n} (${examId}).`, 422);
    try {
      await c.files.put(m.dir + "readings.json", encode(parsed.data), "application/json", true);
      const record = await c.files.json("study/.generated.json");
      const key = `mock-${m.n}/readings.json`;
      if (record && typeof record === "object" && !Array.isArray(record) && key in record) {
        const rest = { ...(record as Record<string, unknown>) };
        delete rest[key];
        await c.files.put("study/.generated.json", encode(rest), "application/json", true);
      }
    } catch (e) {
      return err(`Your answers could not be saved: ${message(e)}`, 500);
    }
    return ok(null);
  }

  async start(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const options = await readJsonBody(request, StartOptions);
    if ("error" in options) return failure(options.error, 400);
    const exam = await this.examFacts(found.c, found.m);
    if (!exam) return failure("This mock's exam.json is unreadable, so its time limit is unknown.", 409);
    const now = this.now();
    try {
      const attempt = await startAttempt(this.attempts(found.uid, found.c, found.m), now, exam.id, exam.time_limit_minutes, options.data.factor ?? 1);
      return json({ attempt, server_time: now.toISOString() }, 200);
    } catch (e) {
      return failure(message(e), 409);
    }
  }

  async timeUp(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const options = await readJsonBody(request, NoOptions);
    if ("error" in options) return failure(options.error, 400);
    const store = this.attempts(found.uid, found.c, found.m);
    const id = `mock-${found.m.n}`;
    const now = this.now();
    try {
      const attempt = await store.get(id);
      if (!attempt) return failure("This mock has not been started.", 404);
      const left = remainingMs(attempt, now);
      if (left > 0) return json({ error: "Time is not up yet.", remaining_ms: left }, 409);
      const marked = await markTimeUp(store, id, now);
      const after = await store.get(id);
      return json({ marked, time_up_at: after?.time_up_at ?? null }, 200);
    } catch (e) {
      return failure(message(e), 409);
    }
  }

  async file(course: string, rawN: string, name: string): Promise<Response> {
    const uid = await this.routeUser();
    if (uid instanceof Response) return uid;
    const upload = name.startsWith("upload-") ? name.slice("upload-".length) : null;
    const rule = upload === null && Object.hasOwn(MOCK_FILES, name) ? MOCK_FILES[name] : undefined;
    if (upload === null ? !rule : !SERVER_NAME.test(upload)) return failure("No such file.", 404);
    const found = await this.routeMock(course, rawN);
    if (found instanceof Response) return found;
    const { c, m } = found;
    if (upload !== null) {
      const entry = (await this.uploads(uid, c, m)).entries.find((u) => u.file === upload);
      const bytes = entry ? await c.files.bytes(m.dir + "uploads/" + entry.file) : null;
      if (!entry || !bytes) return failure("No such file.", 404);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "content-type": MIME[entry.type], "cache-control": "no-store", "x-content-type-options": "nosniff", "content-disposition": `inline; filename="${entry.file}"` },
      });
    }
    if (rule!.graded && !isFile(m.items, "grade.json")) return failure("The key is shown once the mock has been graded.", 404);
    const bytes = isFile(m.items, name) ? await c.files.bytes(m.dir + name) : null;
    if (!bytes) return failure(name === "score-sheet.pdf" ? "The score sheet for this mock has not been made yet." : "No such file.", 404);
    return mockFileResponse(bytes, name, m.n);
  }

  /** Hosted photos are uploaded in three steps (signUpload, the browser's PUT, finishUpload); this multipart route is not used. */
  async upload(): Promise<Response> {
    return failure(MOVED, 410);
  }

  /** Removes one photo: a single Storage delete of a listed, server-named object. */
  async removeUpload(request: Request, course: string, rawN: string): Promise<Response> {
    const found = await this.routeMock(course, rawN, untrustedPost(request));
    if (found instanceof Response) return found;
    const { uid, c, m } = found;
    const body = await readJsonBody(request, RemoveOptions);
    if ("error" in body) return failure(body.error, 400);
    const name = body.data.file;
    if (!SERVER_NAME.test(name)) return failure("No such photo.", 400);
    try {
      const before = await this.uploads(uid, c, m);
      if (!before.entries.some((u) => u.file === name)) return failure("No such photo.", 404);
      await c.files.remove(m.dir + "uploads/" + name);
      return json({ checklist: await this.checklist(c, m, before.entries.filter((u) => u.file !== name)) }, 200);
    } catch (e) {
      return failure(`The photo could not be removed: ${message(e)}`, 500);
    }
  }
}

/** Hosted mode: the signed-in user's courses in Supabase (rows, and Storage under `<user id>/<course id>/`). */
export function supabaseStore(ctx: HostedContext): CourseStore {
  return new HostedStore(ctx);
}
