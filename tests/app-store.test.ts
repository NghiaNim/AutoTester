import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listCourses } from "@/lib/app/courses";
import { folderStore } from "@/lib/app/store/folder";
import { supabaseStore } from "@/lib/app/store/supabase";
import type { HostedContext } from "@/lib/app/store/supabase";
import { studyMode } from "@/lib/app/store/types";
import type { Checklist } from "@/lib/app/submit";
import { STALE } from "@/lib/app/submit";
import { qrPayload } from "@/lib/render/qr";
import { MaterialSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import { FakeSupabase } from "./helpers/fake-supabase";
import { FAKE_STYLE } from "./helpers/study-course";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CA = "11111111-1111-4111-8111-111111111111";
const CB = "22222222-2222-4222-8222-222222222222";
const EXAM_ID = "ex-host1";
const T0 = new Date("2026-12-05T09:00:00.000Z");
const MIN = 60_000;

const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
const exam = RenderedExamSchema.parse({
  schema_version: 1,
  id: EXAM_ID,
  title: "Hosted mock",
  version: 1,
  general_knowledge: false,
  time_limit_minutes: 30,
  general_instructions: "",
  total_points: 6,
  sections: [{ id: "s1", title: "Concepts", instructions: "Answer all." }],
  questions: [
    { number: 1, section_id: "s1", type: "multiple_choice", prompt_md: "Which?", options: ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Choice ${label}` })), matching: null, parts: null, points: 2, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c1"] },
    { number: 2, section_id: "s1", type: "short_answer", prompt_md: "Explain.", options: null, matching: null, parts: null, points: 4, answer_space: { kind: "lines", lines: 4 }, topic_id: "t1", source_chunk_ids: ["c1"] },
  ],
  layout_manifest: {
    paper_size: "letter",
    unit: "pt",
    page_count: 2,
    pages: [
      { page: 1, qr_payload: qrPayload(EXAM_ID, 1, 2), questions: [{ number: 1, answer_boxes: [box] }] },
      { page: 2, qr_payload: qrPayload(EXAM_ID, 2, 2), questions: [{ number: 2, answer_boxes: [box] }] },
    ],
  },
});
const materials = MaterialSetSchema.parse({
  schema_version: 1,
  id: "mat-1",
  chunks: [{ id: "c1", text: "chunk one", source: { kind: "file", file: "week1-slides.pdf", page: 1, slide: null } }],
  topics: [{ id: "t1", name: "Alpha", weight: 1, chunk_ids: ["c1"], excluded: false, unit: "Foundations" }],
  topic_list_only: false,
});
const readingSet = (readings: object[]) => ({ schema_version: 1, exam_id: EXAM_ID, page_report: { expected_pages: 2, missing: [], duplicate: [], foreign: [] }, readings });
const reading = (number: number, page: number, extra: object = {}) => ({ number, page, state: "answered", transcription: "x", selected_option: null, confidence: 0.95, ...extra });

const clock = { now: T0 };
let fake: FakeSupabase;

const HOST = "study.example.com";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://${HOST}/api/x`, { method: "POST", headers: { host: HOST, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

const J1 = "33333333-3333-4333-8333-333333333333";
const JB = "44444444-4444-4444-8444-444444444444";
const R1 = "55555555-5555-4555-8555-555555555555";

function store(uid: string | null, getUser: () => Promise<string | null> = async () => uid, extra: Partial<HostedContext> = {}) {
  const ctx: HostedContext = {
    getUser,
    userDb: () => fake.client(uid ? { kind: "user", uid } : { kind: "anon" }),
    serviceDb: () => fake.client({ kind: "service" }),
    userCapUsd: 5,
    jobCapUsd: 2,
    maxCallUsd: 0.1,
    now: () => clock.now,
    ...extra,
  };
  return supabaseStore(ctx);
}

const at = (uid: string, course: string, rel: string) => `${uid}/${course}/${rel}`;
/** A prepared course with mock 1 in Storage, as the worker leaves it. */
function seedCourse(uid: string, course: string, name: string) {
  fake.tables.courses.push({ id: course, user_id: uid, name, created_at: T0.toISOString() });
  fake.put(at(uid, course, "course.json"), JSON.stringify({ name }));
  fake.put(at(uid, course, "study/style.json"), JSON.stringify(StyleProfileSchema.parse(FAKE_STYLE)));
  fake.put(at(uid, course, "study/materials.json"), JSON.stringify(materials));
  fake.put(at(uid, course, "study/past-questions.json"), "{}");
  fake.put(at(uid, course, "study/mock-1/exam.json"), JSON.stringify(exam));
  fake.put(at(uid, course, "study/mock-1/exam.pdf"), "%PDF-exam");
  fake.put(at(uid, course, "study/mock-1/key.pdf"), "%PDF-key");
}
const grade = (uid: string, course: string) => {
  fake.put(at(uid, course, "study/mock-1/grade.json"), JSON.stringify({ total_points: 4, max_points: 6 }));
  fake.put(at(uid, course, "study/mock-1/report.html"), "<p>report</p>");
};

const pagePhoto = (examId: string, page: number) => QRCode.toBuffer(qrPayload(examId, page, 2), { type: "png", width: 600, margin: 4 });

async function uploadRequest(bytes: Uint8Array, headers: Record<string, string> = {}): Promise<Request> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "IMG_0001.png");
  const draft = new Request(`https://${HOST}/x`, { method: "POST", body: form });
  const body = new Uint8Array(await draft.arrayBuffer());
  return new Request(`https://${HOST}/api/c/${CA}/m/1/uploads`, {
    method: "POST",
    headers: { host: HOST, "x-study-upload": "1", "content-type": draft.headers.get("content-type")!, "content-length": String(body.length), ...headers },
    body,
  });
}
type Signed = { status: number; id?: string; url?: string; content_type?: string; error?: string };
async function signPhoto(uid: string, body: object, headers: Record<string, string> = {}): Promise<Signed> {
  const res = await store(uid).signUpload(post(body, headers), CA, "1");
  return { status: res.status, ...((await res.json()) as object) };
}
/** The browser's three steps for a hosted photo: sign, PUT straight to Storage, finish. */
async function upload(uid: string, bytes: Uint8Array) {
  const signed = await signPhoto(uid, { name: "IMG_0001.png", size: bytes.length, type: "image/png" });
  if (signed.status !== 200) return { status: signed.status, error: signed.error } as { status: number; upload?: { file: string; minutes_late: number | null }; checklist?: Checklist; error?: string };
  expect(fake.putSigned(signed.url!, bytes)).toBe(200);
  const res = await store(uid).finishUpload(post({ id: signed.id }), CA, "1");
  return { status: res.status, ...((await res.json()) as { upload?: { file: string; minutes_late: number | null }; checklist?: Checklist; error?: string }) };
}
const pendingNames = (uid: string) => [...fake.objects.keys()].filter((k) => k.startsWith(`${uid}/pending/`));

beforeEach(() => {
  clock.now = T0;
  fake = new FakeSupabase(() => clock.now);
  seedCourse(A, CA, "Physics");
  seedCourse(B, CB, "Biology");
});

describe("studyMode", () => {
  it("is local unless STUDY_MODE says hosted, and refuses anything else", () => {
    expect(studyMode({})).toEqual({ data: "local", error: null });
    expect(studyMode({ STUDY_MODE: "local" }).data).toBe("local");
    expect(studyMode({ STUDY_MODE: " hosted " }).data).toBe("hosted");
    expect(studyMode({ STUDY_MODE: "cloud" }).error).toMatch(/STUDY_MODE/);
  });

  it("refuses local mode on Vercel (VERCEL is set), with a message that says to set STUDY_MODE=hosted", () => {
    for (const env of [{ VERCEL: "1" }, { VERCEL: "1", STUDY_MODE: "local" }]) {
      const mode = studyMode(env);
      expect(mode.error).toMatch(/Vercel/);
      expect(mode.error).toMatch(/STUDY_MODE=hosted/);
    }
    expect(studyMode({ VERCEL: "1", STUDY_MODE: "hosted" }).data).toBe("hosted");
    expect(studyMode({ VERCEL: "" }).data).toBe("local");
  });

  it("the server refuses to start in local mode on Vercel (instrumentation register)", async () => {
    const { register } = await import("@/instrumentation");
    const saved = { VERCEL: process.env.VERCEL, STUDY_MODE: process.env.STUDY_MODE };
    try {
      process.env.VERCEL = "1";
      delete process.env.STUDY_MODE;
      expect(() => register()).toThrow(/STUDY_MODE=hosted/);
      process.env.STUDY_MODE = "hosted";
      expect(() => register()).not.toThrow();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("folder store", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "mts-store-"));
    await mkdir(path.join(root, "c1", "study"), { recursive: true });
    await writeFile(path.join(root, "c1", "study", "style.json"), "{}");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads the course folders through the same functions the local app always used", async () => {
    const s = folderStore({ root, capRoot: root });
    expect(s.mode).toBe("local");
    expect(await s.listCourses()).toEqual(await listCourses(root));
    expect(await s.coursePage("nope")).toBeNull();
    expect((await s.coursePage("c1"))?.id).toBe("c1");
    expect(await s.mockPage("c1", "1")).toBeNull();
  });
});

describe("hosted store: who may see what", () => {
  it("with no session: screens show nothing and every route answers 401", async () => {
    const s = store(null);
    expect(await s.listCourses()).toBeNull();
    expect(await s.coursePage(CA)).toBeNull();
    expect(await s.mockPage(CA, "1")).toBeNull();
    expect((await s.prep(post({}), CA)).status).toBe(401);
    expect((await s.start(post({}), CA, "1")).status).toBe(401);
    expect((await s.file(CA, "1", "exam.pdf")).status).toBe(401);
    expect((await s.job(CA, "x")).status).toBe(401);
    // The session is checked before anything else: a bad file name, a cross-site post, an upload or a removal all get 401.
    expect((await s.file(CA, "1", "../secret")).status).toBe(401);
    expect((await s.file("nope", "x", "grade.json")).status).toBe(401);
    expect((await s.prep(post({}, { "sec-fetch-site": "cross-site" }), CA)).status).toBe(401);
    expect((await s.signUpload(post({ size: 1 }, { "sec-fetch-site": "cross-site" }), CA, "1")).status).toBe(401);
    expect((await s.finishUpload(post({ id: R1 }), CA, "1")).status).toBe(401);
    expect((await s.removeUpload(post({ file: "x" }), CA, "1")).status).toBe(401);
    expect(fake.tables.jobs).toHaveLength(0);
  });

  it("when the session cannot be checked, routes answer 503 (not 401)", async () => {
    const s = store(null, async () => {
      throw new Error("auth server unreachable");
    });
    expect((await s.prep(post({}), CA)).status).toBe(503);
    expect((await s.file(CA, "1", "exam.pdf")).status).toBe(503);
    await expect(s.listCourses()).rejects.toThrow();
  });

  it("lists only the signed-in user's courses, by name, with their state from Storage", async () => {
    grade(A, CA);
    expect(await store(A).listCourses()).toEqual([{ id: CA, name: "Physics", prepared: true, mocks: 1, last_result: { mock: 1, total: 4, max: 6 } }]);
    expect((await store(B).listCourses())?.map((c) => c.name)).toEqual(["Biology"]);
  });

  it("another user's course, mock, file or job is not there (404), and a bad id is refused", async () => {
    const s = store(A);
    expect(await s.coursePage(CB)).toBeNull();
    expect(await s.mockPage(CB, "1")).toBeNull();
    expect(await s.submitPage(CB, "1")).toBeNull();
    expect(await s.coursePage("../x")).toBeNull();
    expect((await s.file(CB, "1", "exam.pdf")).status).toBe(404);
    expect((await s.prep(post({}), CB)).status).toBe(404);
    expect((await s.start(post({}), CB, "1")).status).toBe(404);
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: JB, user_id: B, course_id: CB, kind: "prep" });
    expect((await s.job(CB, JB)).status).toBe(404);
    expect((await s.job(CA, JB)).status).toBe(404);
    expect((await s.job(CA, "not-a-uuid")).status).toBe(404);
    expect(fake.tables.jobs).toHaveLength(1);
    expect(fake.tables.attempts).toHaveLength(0);
  });
});

describe("hosted store: course screen and paid jobs", () => {
  it("shows the overview, the make-mock action, the cap left and the latest job (queued shows as running)", async () => {
    fake.tables.spend.push({ user_id: A, total_usd: 4.25 });
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: J1, user_id: A, course_id: CA, kind: "exam", input: {} });
    const page = await store(A).coursePage(CA);
    expect(page?.name).toBe("Physics");
    expect(page?.actions).toEqual(["make_mock"]);
    expect(page?.overview?.mocks.map((m) => [m.n, m.status])).toEqual([[1, "ready"]]);
    expect(page?.overview?.topics).toEqual([{ id: "t1", title: "Alpha", weight: 1 }]);
    expect(page?.cap).toEqual({ usd: 0.75 });
    expect(page?.job).toMatchObject({ id: J1, kind: "exam", status: "running" });
    expect(page?.being_made).toBe(true);
  });

  it("an unread course offers only prep", async () => {
    fake.objects.delete(at(A, CA, "study/style.json"));
    const page = await store(A).coursePage(CA);
    expect(page?.overview).toBeNull();
    expect(page?.actions).toEqual(["prep"]);
    expect((await store(A).makeMock(post({}), CA)).status).toBe(409);
  });

  it("prep queues a job row written by the server, capped by the job cap and the user's cap left", async () => {
    fake.tables.spend.push({ user_id: A, total_usd: 3.5 });
    const res = await store(A).prep(post({}), CA);
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    expect(fake.tables.jobs).toHaveLength(2 - 1);
    expect(fake.tables.jobs[0]).toMatchObject({ id, user_id: A, course_id: CA, kind: "prep", status: "queued", input: {}, cap_usd: 1.5 });
    expect(fake.writes.filter((w) => w.table === "jobs").every((w) => w.role === "service")).toBe(true);
    const job = await store(A).job(CA, id);
    expect(job.status).toBe(200);
    expect(await job.json()).toMatchObject({ id, kind: "prep", status: "running", lines: [], spent_usd: 0, cap_usd: 1.5 });
  });

  it("make mock passes the options to the job, within the worker's limits", async () => {
    const res = await store(A).makeMock(post({ questions: 12, minutes: 45 }), CA);
    expect(res.status).toBe(202);
    expect(fake.tables.jobs[0]).toMatchObject({ kind: "exam", input: { questions: 12, minutes: 45 }, cap_usd: 2 });
    expect((await store(A).makeMock(post({ questions: 5000 }), CA)).status).toBe(400);
  });

  it("refuses a second job while one is queued or running, and refuses past the spend cap", async () => {
    expect((await store(A).prep(post({}), CA)).status).toBe(202);
    const again = await store(A).prep(post({}), CA);
    expect(again.status).toBe(409);
    fake.tables.jobs[0].status = "done";
    fake.tables.spend.push({ user_id: A, total_usd: 4.99 });
    const capped = await store(A).prep(post({}), CA);
    expect(capped.status).toBe(409);
    expect(((await capped.json()) as { error: string }).error).toMatch(/spend cap/i);
    expect(fake.tables.jobs).toHaveLength(1);
  });

  it("two starts at the same moment queue one job: the database's one-active-job index turns the second into 409", async () => {
    const results = await Promise.all([store(A).prep(post({}), CA), store(A).prep(post({}), CA)]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    const refused = results.find((r) => r.status === 409)!;
    expect(((await refused.json()) as { error: string }).error).toMatch(/already running/);
    expect(fake.tables.jobs).toHaveLength(1);
  });

  it("refuses a post from another site or that is not JSON", async () => {
    expect((await store(A).prep(post({}, { "sec-fetch-site": "cross-site" }), CA)).status).toBe(403);
    expect((await store(A).prep(post({}, { origin: "https://evil.example" }), CA)).status).toBe(403);
    expect((await store(A).prep(post({}, { origin: `https://${HOST}` }), CA)).status).toBe(202);
    const form = new Request(`https://${HOST}/x`, { method: "POST", headers: { host: HOST, "content-type": "text/plain" }, body: "{}" });
    expect((await store(B).prep(form, CB)).status).toBe(415);
  });

  it("Origin: null (a same-origin form under a strict Referrer-Policy) passes only with Sec-Fetch-Site: same-origin", async () => {
    expect((await store(A).prep(post({}, { origin: "null" }), CA)).status).toBe(403);
    expect((await store(A).prep(post({}, { origin: "null", "sec-fetch-site": "cross-site" }), CA)).status).toBe(403);
    expect((await store(A).prep(post({}, { origin: "null", "sec-fetch-site": "same-site" }), CA)).status).toBe(403);
    expect(fake.tables.jobs).toHaveLength(0);
    expect((await store(A).prep(post({}, { origin: "null", "sec-fetch-site": "same-origin" }), CA)).status).toBe(202);
  });
});

describe("hosted store: sitting a mock", () => {
  it("start makes the attempt once (server-written); the mock page shows it; time-up marks it exactly once", async () => {
    const s = store(A);
    const first = await s.start(post({ factor: 1.5 }), CA, "1");
    expect(first.status).toBe(200);
    const { attempt } = (await first.json()) as { attempt: { started_at: string; deadline: string; minutes: number; extra_time_factor: number; exam_id: string } };
    expect(attempt).toMatchObject({ exam_id: EXAM_ID, minutes: 30, extra_time_factor: 1.5, started_at: T0.toISOString(), deadline: new Date(T0.getTime() + 45 * MIN).toISOString() });
    expect(fake.tables.attempts).toEqual([expect.objectContaining({ course_id: CA, mock_n: 1, user_id: A, exam_id: EXAM_ID, minutes: 30, extra_time_factor: 1.5, time_up_at: null })]);
    expect(fake.writes.filter((w) => w.table === "attempts").every((w) => w.role === "service")).toBe(true);

    clock.now = new Date(T0.getTime() + 5 * MIN);
    const second = await s.start(post({}), CA, "1");
    expect(((await second.json()) as { attempt: { started_at: string } }).attempt.started_at).toBe(T0.toISOString());

    // The attempt keeps its own timing: a later change to exam.json does not move the clock.
    fake.put(at(A, CA, "study/mock-1/exam.json"), JSON.stringify({ ...exam, time_limit_minutes: 99 }));
    const page = await s.mockPage(CA, "1");
    fake.put(at(A, CA, "study/mock-1/exam.json"), JSON.stringify(exam));
    expect(page?.attempt).toMatchObject({ minutes: 30, extra_time_factor: 1.5, exam_id: EXAM_ID });
    expect(page).toMatchObject({ n: 1, title: "Hosted mock", key: false, report: false, summary: { status: "sitting", minutes: 99, total_points: 6 } });
    expect(page?.attempt?.deadline).toBe(attempt.deadline);

    const early = await s.timeUp(post({}), CA, "1");
    expect(early.status).toBe(409);
    clock.now = new Date(T0.getTime() + 46 * MIN);
    const marks = await Promise.all([s.timeUp(post({}), CA, "1"), s.timeUp(post({}), CA, "1")]);
    const bodies = (await Promise.all(marks.map((r) => r.json()))) as { marked: boolean; time_up_at: string }[];
    expect(bodies.filter((b) => b.marked)).toHaveLength(1);
    expect((await s.mockPage(CA, "1"))?.summary.status).toBe("time_up");
  });

  it("serves the exam PDF; the key and report only once graded", async () => {
    const s = store(A);
    const pdf = await s.file(CA, "1", "exam.pdf");
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(await pdf.text()).toBe("%PDF-exam");
    expect((await s.file(CA, "1", "key.pdf")).status).toBe(404);
    expect((await s.file(CA, "1", "grade.json")).status).toBe(404);
    grade(A, CA);
    expect((await s.file(CA, "1", "key.pdf")).status).toBe(200);
    const report = await s.file(CA, "1", "report.html");
    expect(report.headers.get("content-security-policy")).toContain("sandbox");
    expect(await s.reportPage(CA, "1")).toMatchObject({ graded: true, total: 4, max: 6, report: true, key: true });
  });
});

describe("hosted store: uploads, read, confirm and grade", () => {
  it("saves a photo under the user's prefix with a server-made name and returns the checklist", async () => {
    const res = await upload(A, await pagePhoto(EXAM_ID, 1));
    expect(res.status).toBe(200);
    expect(res.upload?.file).toMatch(/^\d{13}-0\.png$/);
    expect(fake.objects.has(at(A, CA, `study/mock-1/uploads/${res.upload!.file}`))).toBe(true);
    // Hosted keeps no index: the photos are listed from Storage, as the worker reads them.
    expect(fake.objects.has(at(A, CA, "study/mock-1/uploads/index.json"))).toBe(false);
    expect(res.checklist).toMatchObject({ expected_pages: 2, found: [1], missing: [2], error: null });

    const photo = await store(A).file(CA, "1", `upload-${res.upload!.file}`);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/png");
    expect((await store(B).file(CA, "1", `upload-${res.upload!.file}`)).status).toBe(404);

    const page = await store(A).submitPage(CA, "1");
    expect(page?.checklist.found).toEqual([1]);
    expect((await store(A).mockPage(CA, "1"))?.summary.status).toBe("submitted");

    const removed = await store(A).removeUpload(post({ file: res.upload!.file }), CA, "1");
    expect(removed.status).toBe(200);
    expect(fake.objects.has(at(A, CA, `study/mock-1/uploads/${res.upload!.file}`))).toBe(false);
    expect((await store(A).removeUpload(post({ file: res.upload!.file }), CA, "1")).status).toBe(404);
  });

  it("lists photos from Storage with time and lateness from the server-made name", async () => {
    await store(A).start(post({}), CA, "1");
    clock.now = new Date(T0.getTime() + 35 * MIN);
    const late = await upload(A, await pagePhoto(EXAM_ID, 1));
    expect(late.upload?.minutes_late).toBe(5);
    const page = await store(A).submitPage(CA, "1");
    expect(page?.checklist.photos).toEqual([expect.objectContaining({ file: late.upload!.file, type: "png", minutes_late: 5, page: 1 })]);
  });

  it("with the worker's read-set.json, readings are stale exactly when the photos differ from the ones read", async () => {
    const first = await upload(A, await pagePhoto(EXAM_ID, 1));
    fake.put(at(A, CA, "study/mock-1/readings.json"), JSON.stringify(readingSet([reading(1, 1, { selected_option: "A", transcription: null }), reading(2, 2)])));
    fake.put(at(A, CA, "study/mock-1/uploads/read-set.json"), JSON.stringify({ files: [first.upload!.file] }));
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(false);
    clock.now = new Date(T0.getTime() + MIN);
    const second = await upload(A, await pagePhoto(EXAM_ID, 2));
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(true);
    await store(A).removeUpload(post({ file: second.upload!.file }), CA, "1");
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(false);
    await store(A).removeUpload(post({ file: first.upload!.file }), CA, "1");
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(true);
  });

  it("refuses PDFs, non-photos and uploads not from the app's page; a bad stored object is deleted", async () => {
    expect((await upload(A, new TextEncoder().encode("%PDF-1.4 x"))).status).toBe(415);
    expect((await upload(A, new TextEncoder().encode("hello"))).status).toBe(415);
    expect(pendingNames(A)).toEqual([]);
    expect((await signPhoto(A, { name: "pages.pdf", size: 10, type: "application/pdf" })).status).toBe(415);
    expect((await signPhoto(A, { name: "IMG.png", size: 26 * 1024 * 1024, type: "image/png" })).status).toBe(413);
    expect((await signPhoto(A, { name: "IMG.png", size: 10, type: "image/png" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    // The multipart route is not used in hosted mode (a Vercel function takes at most ~4.5 MB).
    expect((await store(A).upload(await uploadRequest(await pagePhoto(EXAM_ID, 1)), CA, "1")).status).toBe(410);
    expect([...fake.objects.keys()].some((k) => k.includes("/uploads/"))).toBe(false);
  });

  it("signs a server-chosen pending path; unfinished photos stay hidden, and no one else can finish them", async () => {
    const bytes = await pagePhoto(EXAM_ID, 1);
    const signed = await signPhoto(A, { name: "IMG_0001.HEIC", size: bytes.length, type: "image/png" });
    expect(signed).toMatchObject({ status: 200, content_type: "image/png" });
    expect(fake.signed.get(new URL(signed.url!).searchParams.get("token")!)).toBe(`${A}/pending/${CA}/${signed.id}/photo-1.png`);
    expect(fake.putSigned(signed.url!, bytes)).toBe(200);
    // Not finished: not a photo of the mock, and not under the course folder the worker mirrors.
    expect((await store(A).submitPage(CA, "1"))?.checklist.photos).toEqual([]);
    expect((await store(A).mockPage(CA, "1"))?.summary.status).toBe("ready");
    expect((await store(A).read(post({}), CA, "1")).status).toBe(409);
    expect([...fake.objects.keys()].filter((k) => k.startsWith(at(A, CA, "")) && k.includes("uploads"))).toEqual([]);
    // Another user cannot finish it, into A's course or their own.
    expect((await store(B).finishUpload(post({ id: signed.id }), CA, "1")).status).toBe(404);
    expect((await store(B).finishUpload(post({ id: signed.id }), CB, "1")).status).toBe(404);
    expect((await store(A).finishUpload(post({ id: "../x" }), CA, "1")).status).toBe(404);
    const done = await store(A).finishUpload(post({ id: signed.id }), CA, "1");
    expect(done.status).toBe(200);
    expect(pendingNames(A)).toEqual([]);
    expect((await store(A).submitPage(CA, "1"))?.checklist.found).toEqual([1]);
  });

  it("read needs photos, then queues a read job for the mock", async () => {
    expect((await store(A).read(post({}), CA, "1")).status).toBe(409);
    await upload(A, await pagePhoto(EXAM_ID, 1));
    const res = await store(A).read(post({}), CA, "1");
    expect(res.status).toBe(202);
    expect(fake.tables.jobs[0]).toMatchObject({ kind: "read", input: { n: 1 } });
  });

  it("grade uses readings read from the current photos; changed photos make them stale", async () => {
    await store(A).start(post({}), CA, "1");
    clock.now = new Date(T0.getTime() + 20 * MIN);
    await upload(A, await pagePhoto(EXAM_ID, 1));
    clock.now = new Date(T0.getTime() + 21 * MIN);
    expect((await store(A).grade(post({}), CA, "1")).status).toBe(409); // not read yet
    // The worker ran a read job and wrote readings.json.
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: R1, user_id: A, course_id: CA, kind: "read", input: { n: 1 }, status: "done", finished_at: clock.now.toISOString() });
    clock.now = new Date(T0.getTime() + 22 * MIN);
    fake.put(at(A, CA, "study/mock-1/readings.json"), JSON.stringify(readingSet([reading(1, 1, { state: "answered", selected_option: "A", transcription: null }), reading(2, 2)])));
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(false);

    const res = await store(A).grade(post({}), CA, "1");
    expect(res.status).toBe(202);
    expect(fake.tables.jobs.find((j) => j.kind === "grade")).toMatchObject({ input: { n: 1, timing: { time_used_minutes: 20, minutes_late: 0 } } });
    fake.tables.jobs.find((j) => j.kind === "grade")!.status = "failed";

    clock.now = new Date(T0.getTime() + 23 * MIN);
    await upload(A, await pagePhoto(EXAM_ID, 2));
    expect((await store(A).submitPage(CA, "1"))?.stale).toBe(true);
    const stale = await store(A).grade(post({}), CA, "1");
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe(STALE);
  });

  it("confirm saves the owner's readings as their own edit, then queues the grade job", async () => {
    await upload(A, await pagePhoto(EXAM_ID, 1));
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: R1, user_id: A, course_id: CA, kind: "read", input: { n: 1 }, status: "done" });
    clock.now = new Date(T0.getTime() + MIN);
    fake.put(at(A, CA, "study/mock-1/readings.json"), JSON.stringify(readingSet([reading(1, 1, { selected_option: "A", transcription: null }), reading(2, 2, { confidence: 0.2 })])));
    fake.put(at(A, CA, "study/.generated.json"), JSON.stringify({ "mock-1/readings.json": "abc", "style.json": "def" }));

    expect((await store(A).reviewPage(CA, "1"))?.items.map((i) => i.number)).toEqual([2]);
    expect((await store(A).confirm(post({ readings: [] }), CA, "1")).status).toBe(400);
    const res = await store(A).confirm(post({ readings: [{ number: 2, state: "answered", transcription: "my answer" }] }), CA, "1");
    expect(res.status).toBe(202);
    const saved = JSON.parse(fake.text(at(A, CA, "study/mock-1/readings.json"))!) as { readings: { number: number; transcription: string; confidence: number }[] };
    expect(saved.readings.find((r) => r.number === 2)).toMatchObject({ transcription: "my answer", confidence: 1 });
    expect(JSON.parse(fake.text(at(A, CA, "study/.generated.json"))!)).toEqual({ "style.json": "def" });
    expect(fake.tables.jobs.find((j) => j.kind === "grade")).toMatchObject({ input: { n: 1 } });
  });
});

describe("hosted store: the worker's budget rule is checked before queueing", () => {
  it("refuses to queue a job whose budget is under 4 x MAX_CALL_USD + $0.05, as the worker would", async () => {
    const s = (spent: number) => {
      fake.tables.spend = [{ user_id: A, total_usd: spent }];
      return store(A, async () => A, { maxCallUsd: 0.25 });
    };
    const refused = await s(4.25).prep(post({}), CA);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/\$1\.05/);
    expect(fake.tables.jobs).toHaveLength(0);
    expect(await s(4.25).spendCap()).toEqual({ error: expect.stringMatching(/\$1\.05/) });
    // $1.10 left is enough.
    expect(await s(3.9).spendCap()).toEqual({ usd: 1.1 });
    expect((await s(3.9).makeMock(post({}), CA)).status).toBe(202);
  });

  it("an invite's cap override (userCapFor) replaces USER_SPEND_CAP_USD, so the web queues what the worker will run", async () => {
    fake.tables.spend = [{ user_id: A, total_usd: 6 }];
    const asked: string[] = [];
    const raised = store(A, async () => A, { userCapFor: async (uid) => (asked.push(uid), 20) });
    expect(await raised.spendCap()).toEqual({ usd: 2 });
    expect((await raised.prep(post({}), CA)).status).toBe(202);
    expect(asked).toContain(A);
    expect(await store(A).spendCap()).toEqual({ error: expect.stringMatching(/\$5\.00 spend cap/) });
  });
});

describe("hosted store: answer keys", () => {
  it("users cannot read key.pdf from Storage; the server serves it once the mock is graded and the pages still know it is there", async () => {
    const user = fake.client({ kind: "user", uid: A }).storage.from("courses");
    expect((await user.download(at(A, CA, "study/mock-1/key.pdf"))).error).not.toBeNull();
    const listed = ((await user.list(`${A}/${CA}/study/mock-1`)).data as { name: string }[]).map((i) => i.name);
    expect(listed).not.toContain("key.pdf");
    expect((await store(A).file(CA, "1", "key.pdf")).status).toBe(404);
    expect((await store(A).mockPage(CA, "1"))?.summary.has_key_pdf).toBe(true);
    grade(A, CA);
    const key = await store(A).file(CA, "1", "key.pdf");
    expect(key.status).toBe(200);
    expect(await key.text()).toBe("%PDF-key");
    expect(await store(A).mockPage(CA, "1")).toMatchObject({ key: true, report: true });
    expect(await store(A).reportPage(CA, "1")).toMatchObject({ key: true });
    expect((await store(B).file(CA, "1", "key.pdf")).status).toBe(404);
  });
});

describe("hosted store: the score sheet", () => {
  it("is not offered in hosted mode (no job makes it there); the local app still offers it", async () => {
    expect((await store(A).mockPage(CA, "1"))?.score_sheet).toBe(false);
  });
});

describe("hosted store: cancelling a queued job", () => {
  it("the owner can stop a job no worker has claimed yet; a running, finished or someone else's job is not touched", async () => {
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: J1, user_id: A, course_id: CA, kind: "prep", status: "queued" });
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: JB, user_id: B, course_id: CB, kind: "prep", status: "queued" });
    expect((await store(A).cancelJob(post({}, { "sec-fetch-site": "cross-site" }), CA, J1)).status).toBe(403);
    expect((await store(null).cancelJob(post({}), CA, J1)).status).toBe(401);
    expect((await store(A).cancelJob(post({}), CB, JB)).status).toBe(404);
    expect((await store(A).cancelJob(post({}), CA, JB)).status).toBe(404);
    const res = await store(A).cancelJob(post({}), CA, J1);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: J1, status: "stopped" });
    expect(fake.tables.jobs.find((j) => j.id === J1)).toMatchObject({ status: "stopped", finished_at: T0.toISOString() });
    expect(fake.writes.filter((w) => w.table === "jobs" && w.op === "update").every((w) => w.role === "service")).toBe(true);
    expect(fake.tables.jobs.find((j) => j.id === JB)?.status).toBe("queued");
    // A queued job shows as waiting; the page can now start another one.
    expect((await store(A).prep(post({}), CA)).status).toBe(202);
    const running = fake.tables.jobs.find((j) => j.status === "queued" && j.user_id === A)!;
    running.status = "running";
    const late = await store(A).cancelJob(post({}), CA, String(running.id));
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: string }).error).toMatch(/already started/);
    expect(running.status).toBe("running");
  });

  it("the job a page polls says whether it is still waiting for a worker", async () => {
    fake.tables.jobs.push({ ...fake.defaults("jobs"), id: J1, user_id: A, course_id: CA, kind: "prep", status: "queued" });
    expect(await (await store(A).job(CA, J1)).json()).toMatchObject({ status: "running", queued: true });
    fake.tables.jobs[0].status = "running";
    expect(await (await store(A).job(CA, J1)).json()).not.toHaveProperty("queued");
  });
});

describe("hosted store: upload limits", () => {
  const photoName = (i: number) => `study/mock-1/uploads/${T0.getTime()}-${i}.png`;

  it("takes at most 60 photos per mock, checked at sign and again at finish", async () => {
    for (let i = 0; i < 59; i++) fake.put(at(A, CA, photoName(i)), "png");
    const bytes = await pagePhoto(EXAM_ID, 1);
    const signed = await signPhoto(A, { name: "IMG.png", size: bytes.length, type: "image/png" });
    expect(signed.status).toBe(200);
    expect(fake.putSigned(signed.url!, bytes)).toBe(200);
    fake.put(at(A, CA, photoName(59)), "png");
    const late = await store(A).finishUpload(post({ id: signed.id }), CA, "1");
    expect(late.status).toBe(409);
    expect(((await late.json()) as { error: string }).error).toMatch(/60 photos/);
    expect(pendingNames(A)).toEqual([]);
    expect((await signPhoto(A, { name: "IMG.png", size: 10, type: "image/png" })).status).toBe(409);
  });

  it("records every sign in a service-only table, and finish takes only an upload the server signed", async () => {
    const bytes = await pagePhoto(EXAM_ID, 1);
    const signed = await signPhoto(A, { name: "IMG.png", size: bytes.length, type: "image/png" });
    expect(fake.tables.upload_signs).toEqual([expect.objectContaining({ id: signed.id, user_id: A, course_id: CA, size: bytes.length, finished_at: null })]);
    expect(fake.writes.filter((w) => w.table === "upload_signs").every((w) => w.role === "service")).toBe(true);
    expect((await fake.client({ kind: "user", uid: A }).from("upload_signs").select()).data).toEqual([]);
    fake.putSigned(signed.url!, bytes);
    expect((await store(A).finishUpload(post({ id: signed.id }), CA, "1")).status).toBe(200);
    expect(fake.tables.upload_signs[0].finished_at).toBe(T0.toISOString());
    // An object at a pending path with no sign of the server's is not taken.
    const forged = "99999999-9999-4999-8999-999999999999";
    fake.put(`${A}/pending/${CA}/${forged}/photo-1.png`, bytes);
    expect((await store(A).finishUpload(post({ id: forged }), CA, "1")).status).toBe(404);
  });

  it("caps unfinished uploads at 300 MB per course and signs at 200 per user per hour", async () => {
    const MB = 1024 * 1024;
    const sign = (over: Partial<Record<string, unknown>>) => fake.tables.upload_signs.push({ id: crypto.randomUUID(), user_id: A, course_id: CA, size: 55 * MB, created_at: T0.toISOString(), finished_at: null, ...over });
    for (let i = 0; i < 5; i++) sign({});
    // Signed over 3 hours ago and never finished: no longer counted (and cleared).
    sign({ created_at: new Date(T0.getTime() - 4 * 60 * MIN).toISOString() });
    expect((await signPhoto(A, { name: "IMG.png", size: 20 * MB, type: "image/png" })).status).toBe(200);
    const full = await signPhoto(A, { name: "IMG.png", size: 10 * MB, type: "image/png" });
    expect(full.status).toBe(429);
    expect(full.error).toMatch(/300 MB/);
    // Another course of the same user has its own room.
    fake.tables.courses.push({ id: R1, user_id: A, name: "Chem", created_at: T0.toISOString() });
    fake.put(at(A, R1, "study/mock-1/exam.json"), JSON.stringify(exam));
    expect((await store(A).signUpload(post({ name: "IMG.png", size: 10 * MB, type: "image/png" }), R1, "1")).status).toBe(200);

    fake.tables.upload_signs = [];
    for (let i = 0; i < 200; i++) sign({ size: 1, finished_at: T0.toISOString(), created_at: new Date(T0.getTime() - 30 * MIN).toISOString() });
    const busy = await signPhoto(A, { name: "IMG.png", size: 10, type: "image/png" });
    expect(busy.status).toBe(429);
    expect(busy.error).toMatch(/hour/);
    for (const row of fake.tables.upload_signs) row.created_at = new Date(T0.getTime() - 61 * MIN).toISOString();
    expect((await signPhoto(A, { name: "IMG.png", size: 10, type: "image/png" })).status).toBe(200);
  });
});
