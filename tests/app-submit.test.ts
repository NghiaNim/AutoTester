import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stampViewer } from "@/lib/app/access";
import { jobStatus } from "@/lib/app/jobs";
import { confirmAction, fileAction, gradeAction, phoneLink, readAction, removeUploadAction, reportPage, reviewPage, submitPage, uploadAction, viewerIsLocal } from "@/lib/app/submit";
import type { Checklist, SubmitEnv } from "@/lib/app/submit";
import { qrPayload } from "@/lib/render/qr";
import { MaterialSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import { isOwnerEdited, openWorkspace, writeGenerated } from "@/lib/study/workspace";
import { ok } from "@/lib/utils/result";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { FAKE_STYLE } from "./helpers/study-course";

const COURSE = "c1";
const EXAM_ID = "ex-sub1";
const T0 = new Date("2026-12-05T09:00:00.000Z");
const MIN = 60_000;

const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
const exam = RenderedExamSchema.parse({
  schema_version: 1,
  id: EXAM_ID,
  title: "Submit mock",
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
const key = { schema_version: 1, exam_id: EXAM_ID, entries: [] };

let root: string;
let courseDir: string;
let mockDir: string;
beforeEach(async () => {
  (globalThis as Record<string, unknown>).__studyAppJobs = undefined;
  root = await mkdtemp(path.join(tmpdir(), "mts-submit-"));
  courseDir = path.join(root, COURSE);
  mockDir = path.join(courseDir, "study", "mock-1");
  await mkdir(mockDir, { recursive: true });
  await writeFile(path.join(courseDir, "study", "style.json"), JSON.stringify(StyleProfileSchema.parse(FAKE_STYLE)));
  await writeFile(path.join(courseDir, "study", "materials.json"), JSON.stringify(materials));
  await writeFile(path.join(mockDir, "exam.json"), JSON.stringify(exam));
  await writeFile(path.join(mockDir, "key.json"), JSON.stringify(key));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A "photo" of a page: just its page code, which is all the free check looks at. */
const pagePhoto = (examId: string, page: number, pageCount = 2) => QRCode.toBuffer(qrPayload(examId, page, pageCount), { type: "png", width: 600, margin: 4 });

const clock = { now: T0 };
const makeIo = vi.fn(() => ok({ deps: fakeDeps(fakeLlm({})), cap_usd: 5 }));
const env = (extra: Partial<SubmitEnv> = {}): SubmitEnv => ({ root, now: () => clock.now, makeIo, ...extra });

function uploadRequest(bytes: Uint8Array, filename: string, headers: Record<string, string> = {}): Request {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), filename);
  return new Request("http://localhost:3000/api/c/c1/m/1/uploads", { method: "POST", headers: { host: "localhost:3000", "x-study-upload": "1", ...headers }, body: form });
}

const jsonPost = (body: unknown) =>
  new Request("http://localhost:3000/api/c/c1/m/1/x", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body) });

async function upload(bytes: Uint8Array, filename = "IMG_0001.png", e = env()) {
  const res = await uploadAction(uploadRequest(bytes, filename), COURSE, "1", e);
  const body = (await res.json()) as { upload?: { file: string; minutes_late: number | null }; checklist?: Checklist; error?: string };
  return { status: res.status, ...body };
}

async function finished(id: string) {
  await vi.waitFor(() => expect(jobStatus(courseDir, id).data?.status).not.toBe("running"), { timeout: 5000 });
  return jobStatus(courseDir, id).data!;
}

const SERVER_NAME = /^\d{13}-\d{1,4}\.(jpg|png|heic|pdf)$/;

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else out.push(full);
  }
  return out;
}

describe("submit, review and report", () => {
  it("an upload outside uploads/ is impossible (name sanitised)", async () => {
    const photo = await pagePhoto(EXAM_ID, 1);
    for (const name of ["../../../escape.png", "/etc/passwd", "..\\..\\win.png", "a/b/c.png", "mock-1/../../x.png"]) {
      const res = await upload(photo, name);
      expect(res.status).toBe(200);
      expect(res.upload!.file).toMatch(SERVER_NAME);
    }
    const all = await filesUnder(root);
    const outside = all.filter((f) => !f.startsWith(path.join(mockDir, "uploads") + path.sep) && !f.includes(`${path.sep}study${path.sep}jobs${path.sep}`));
    // Only the files the test wrote itself are outside uploads/.
    expect(outside.map((f) => path.relative(root, f)).sort()).toEqual(["c1/study/materials.json", "c1/study/mock-1/exam.json", "c1/study/mock-1/key.json", "c1/study/style.json"]);
    for (const f of await readdir(path.join(mockDir, "uploads"))) expect(f === "index.json" || SERVER_NAME.test(f)).toBe(true);

    // Not a picture or a PDF: refused, nothing written.
    const text = await upload(new TextEncoder().encode("#!/bin/sh\necho hi\n"), "page.png");
    expect(text.status).toBe(415);
    // A cross-site form, or a post without the app's own header, is refused.
    expect((await uploadAction(uploadRequest(photo, "p.png", { origin: "http://evil.example" }), COURSE, "1", env())).status).toBe(403);
    expect((await uploadAction(uploadRequest(photo, "p.png", { "sec-fetch-site": "cross-site" }), COURSE, "1", env())).status).toBe(403);
    const noHeader = new Request("http://localhost:3000/x", { method: "POST", headers: { host: "localhost:3000" }, body: (() => { const f = new FormData(); f.append("file", new Blob([new Uint8Array(photo)]), "p.png"); return f; })() });
    expect((await uploadAction(noHeader, COURSE, "1", env())).status).toBe(403);
    // A mock number or course that escapes is refused.
    expect((await uploadAction(uploadRequest(photo, "p.png"), COURSE, "../1", env())).status).toBe(404);
    expect((await uploadAction(uploadRequest(photo, "p.png"), "..", "1", env())).status).toBe(404);
    expect((await readdir(path.join(mockDir, "uploads"))).filter((f) => f !== "index.json")).toHaveLength(5);
  });

  it("an upload with ../ in its client name lands in uploads/ under a server name", async () => {
    clock.now = T0;
    const res = await upload(await pagePhoto(EXAM_ID, 1), "../../evil.png");
    expect(res.status).toBe(200);
    const name = res.upload!.file;
    expect(name).toMatch(SERVER_NAME);
    expect(name.endsWith(".png")).toBe(true);
    expect(existsSync(path.join(mockDir, "uploads", name))).toBe(true);
    expect(existsSync(path.join(courseDir, "evil.png"))).toBe(false);
    expect(existsSync(path.join(root, "evil.png"))).toBe(false);
    const index = JSON.parse(await readFile(path.join(mockDir, "uploads", "index.json"), "utf8")) as { uploads: { file: string; minutes_late: number | null }[] };
    expect(index.uploads.map((u) => u.file)).toEqual([name]);
    // No attempt yet: lateness is unknown.
    expect(index.uploads[0]!.minutes_late).toBeNull();
    // Thumbnails come back only through the allowlisted file route, by server name.
    expect((await fileAction(COURSE, "1", `upload-${name}`, env())).status).toBe(200);
    expect((await fileAction(COURSE, "1", "upload-../exam.json", env())).status).toBe(404);
    expect((await fileAction(COURSE, "1", "upload-index.json", env())).status).toBe(404);
    expect((await fileAction(COURSE, "1", "exam.json", env())).status).toBe(404);
  });

  it("an upload after the deadline is stamped minutes late", async () => {
    const deadline = new Date(T0.getTime() + 30 * MIN);
    await writeFile(path.join(mockDir, "attempt.json"), JSON.stringify({ id: "mock-1", exam_id: EXAM_ID, minutes: 30, extra_time_factor: 1, started_at: T0.toISOString(), deadline: deadline.toISOString(), time_up_at: deadline.toISOString() }));
    clock.now = new Date(deadline.getTime() + 4.5 * MIN);
    const res = await upload(await pagePhoto(EXAM_ID, 1));
    expect(res.upload!.minutes_late).toBe(5);
    clock.now = T0;
  });

  it("the checklist shows a missing page before any paid step", async () => {
    makeIo.mockClear();
    const first = await upload(await pagePhoto(EXAM_ID, 1));
    expect(first.checklist).toMatchObject({ expected_pages: 2, found: [1], missing: [2], duplicate: [], error: null });
    expect(first.checklist!.photos.map((p) => p.page)).toEqual([1]);

    const again = await upload(await pagePhoto(EXAM_ID, 1));
    expect(again.checklist).toMatchObject({ found: [1], missing: [2], duplicate: [1] });
    const other = await upload(await pagePhoto("ex-other", 1));
    expect(other.checklist!.foreign).toHaveLength(1);
    expect(other.checklist!.photos.map((p) => p.status)).toEqual(["page", "duplicate", "foreign"]);
    expect(other.checklist!.photos[2]!.note).toMatch(/another/i);

    // The page itself shows the same checklist, for free.
    const page = await submitPage(root, COURSE, "1");
    expect(page!.checklist.missing).toEqual([2]);

    // Removing the duplicate and the foreign photo, then adding page 2, completes it.
    let last = other.checklist!;
    for (const photo of last.photos.slice(1)) {
      const res = await removeUploadAction(jsonPost({ file: photo.file }), COURSE, "1", env());
      expect(res.status).toBe(200);
      last = ((await res.json()) as { checklist: Checklist }).checklist;
    }
    expect(last).toMatchObject({ found: [1], missing: [2], duplicate: [], foreign: [] });
    const done = await upload(await pagePhoto(EXAM_ID, 2));
    expect(done.checklist).toMatchObject({ found: [1, 2], missing: [] });
    expect((await removeUploadAction(jsonPost({ file: "../exam.json" }), COURSE, "1", env())).status).toBe(400);
    expect(existsSync(path.join(mockDir, "exam.json"))).toBe(true);

    // Nothing paid ran: no job was started and no model was made.
    expect(makeIo).not.toHaveBeenCalled();
    expect(existsSync(path.join(courseDir, "study", "jobs"))).toBe(false);
  });

  it("Read my answers runs the read step on the uploaded photos only when pressed", async () => {
    await upload(await pagePhoto(EXAM_ID, 1));
    await upload(await pagePhoto(EXAM_ID, 2));
    const seen: string[][] = [];
    const readMock = vi.fn(async (_dir: string, n: number, uploads: string[]) => {
      seen.push(uploads);
      return ok({ readings: null as never, page_report: { expected_pages: 2, missing: [], duplicate: [], foreign: [] }, n });
    });
    const res = await readAction(jsonPost({}), COURSE, "1", env({ study: { readMock } }));
    expect(res.status).toBe(202);
    const job = await finished(((await res.json()) as { id: string }).id);
    expect(job).toMatchObject({ kind: "read", status: "done" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!).toHaveLength(2);
    for (const f of seen[0]!) expect(path.dirname(f)).toBe(path.join(mockDir, "uploads"));
  });

  it("confirm saves an owner-edited readings.json and grade uses it", async () => {
    clock.now = T0;
    await writeFile(path.join(mockDir, "attempt.json"), JSON.stringify({ id: "mock-1", exam_id: EXAM_ID, minutes: 30, extra_time_factor: 1, started_at: T0.toISOString(), deadline: new Date(T0.getTime() + 30 * MIN).toISOString(), time_up_at: null }));
    clock.now = new Date(T0.getTime() + 20 * MIN);
    await upload(await pagePhoto(EXAM_ID, 1));
    clock.now = new Date(T0.getTime() + 33 * MIN);
    await upload(await pagePhoto(EXAM_ID, 2));
    const ws = openWorkspace(courseDir);
    await writeGenerated(
      ws,
      "mock-1/readings.json",
      JSON.stringify({
        schema_version: 1,
        exam_id: EXAM_ID,
        page_report: { expected_pages: 2, missing: [], duplicate: [], foreign: [] },
        readings: [
          { number: 1, state: "unreadable", transcription: null, selected_option: null, confidence: 0.2, page: 1 },
          { number: 2, state: "answered", transcription: "Because it halves.", selected_option: null, confidence: 0.95, page: 2 },
        ],
      }),
    );

    // The review lists only the unsure reading, with its answer area cropped from the photo.
    const review = await reviewPage(root, COURSE, "1");
    expect(review!.items.map((i) => i.number)).toEqual([1]);
    expect(review!.items[0]!.options).toEqual(["A", "B", "C", "D"]);
    expect(review!.items[0]!.crop).toMatch(/^data:image\/(png|jpeg);base64,/);
    const page = await submitPage(root, COURSE, "1");
    expect(page!.read).toMatchObject({ unsure: 1 });

    let gradedWith: { readings: unknown; timing: unknown } | null = null;
    const gradeMock = vi.fn(async (dir: string, n: number, _uploads: string[], _io: unknown, timing: unknown) => {
      gradedWith = { readings: JSON.parse(await readFile(path.join(dir, "study", `mock-${n}`, "readings.json"), "utf8")), timing };
      return ok({ total: 2, max: 6, report: "x" });
    });
    const e = env({ study: { gradeMock } });

    // An option that is not on the paper, or leaving the unsure reading out, is refused and saves nothing.
    expect((await confirmAction(jsonPost({ readings: [{ number: 1, state: "answered", selected_option: "Z" }] }), COURSE, "1", e)).status).toBe(400);
    expect((await confirmAction(jsonPost({ readings: [] }), COURSE, "1", e)).status).toBe(400);
    expect(await isOwnerEdited(ws, "mock-1/readings.json")).toBe(false);

    const res = await confirmAction(jsonPost({ readings: [{ number: 1, state: "answered", selected_option: "C" }] }), COURSE, "1", e);
    expect(res.status).toBe(202);
    const job = await finished(((await res.json()) as { id: string }).id);
    expect(job).toMatchObject({ kind: "grade", status: "done" });
    expect(await isOwnerEdited(ws, "mock-1/readings.json")).toBe(true);
    expect(gradeMock).toHaveBeenCalledTimes(1);
    expect(gradedWith!.readings).toMatchObject({
      readings: [
        { number: 1, state: "answered", selected_option: "C", confidence: 1, page: 1 },
        { number: 2, state: "answered", transcription: "Because it halves.", confidence: 0.95 },
      ],
    });
    // Time used runs to the first upload; lateness is the latest upload's.
    expect(gradedWith!.timing).toEqual({ time_used_minutes: 20, minutes_late: 3 });
    clock.now = T0;
  });

  it("the key link is absent before grading and present after", async () => {
    await upload(await pagePhoto(EXAM_ID, 1));
    await upload(await pagePhoto(EXAM_ID, 2));
    await writeGenerated(openWorkspace(courseDir), "mock-1/readings.json", JSON.stringify({ schema_version: 1, exam_id: EXAM_ID, page_report: { expected_pages: 2, missing: [], duplicate: [], foreign: [] }, readings: [] }));
    // key.pdf may already be on disk (the CLI's `key` command), and still stays hidden until graded.
    await writeFile(path.join(mockDir, "key.pdf"), "%PDF-key");
    const before = await reportPage(root, COURSE, "1");
    expect(before).toMatchObject({ graded: false, key: false, report: false });
    expect((await fileAction(COURSE, "1", "key.pdf", env())).status).toBe(404);

    const gradeMock = vi.fn(async () => {
      await writeFile(path.join(mockDir, "grade.json"), JSON.stringify({ total_points: 4, max_points: 6 }));
      await writeFile(path.join(mockDir, "report.html"), "<p>report</p>");
      return ok({ total: 4, max: 6, report: "x" });
    });
    const res = await gradeAction(jsonPost({}), COURSE, "1", env({ study: { gradeMock } }));
    expect(res.status).toBe(202);
    expect((await finished(((await res.json()) as { id: string }).id)).status).toBe("done");

    const after = await reportPage(root, COURSE, "1");
    expect(after).toMatchObject({ graded: true, key: true, report: true, total: 4, max: 6 });
    expect((await fileAction(COURSE, "1", "key.pdf", env())).status).toBe(200);
  });

  it("token QR not rendered for a LAN viewer", async () => {
    const token = "a".repeat(48);
    const base = { lanHost: "192.168.1.20", port: 3000, token, course: "my course", n: 1 };
    expect(phoneLink({ ...base, local: false })).toBeNull();
    expect(phoneLink({ ...base, local: true })).toBe(`http://192.168.1.20:3000/c/my%20course/m/1/submit?t=${token}`);
    expect(phoneLink({ ...base, local: true, lanHost: null })).toBeNull();

    // The server marks the viewer from the socket address; a LAN request cannot claim to be local with a forged header.
    const forged: Record<string, string | string[] | undefined> = { "x-study-viewer": "local" };
    stampViewer(forged, "192.168.1.30");
    expect(viewerIsLocal(new Headers(forged as Record<string, string>))).toBe(false);
    const local: Record<string, string | string[] | undefined> = {};
    stampViewer(local, "127.0.0.1");
    expect(viewerIsLocal(new Headers(local as Record<string, string>))).toBe(true);
    expect(viewerIsLocal(new Headers())).toBe(false);
  });
});
