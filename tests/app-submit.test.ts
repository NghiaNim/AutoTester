import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import QRCode from "qrcode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stampViewer } from "@/lib/app/access";
import { mockSummary } from "@/lib/app/courses";
import { jobStatus } from "@/lib/app/jobs";
import { confirmAction, fileAction, gradeAction, phoneLink, readAction, removeUploadAction, reportPage, reviewPage, submitPage, uploadAction, viewerIsLocal } from "@/lib/app/submit";
import type { Checklist, SubmitEnv } from "@/lib/app/submit";
import { qrPayload } from "@/lib/render/qr";
import { MaterialSetSchema, RenderedExamSchema, StyleProfileSchema } from "@/lib/schemas";
import { isOwnerEdited, openWorkspace, writeGenerated } from "@/lib/study/workspace";
import { err, ok } from "@/lib/utils/result";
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

/** A multipart upload as a browser sends it: with its content-length (unless `withLength` is false). */
async function uploadRequest(bytes: Uint8Array, filename: string, headers: Record<string, string> = {}, withLength = true): Promise<Request> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), filename);
  const draft = new Request("http://localhost:3000/x", { method: "POST", body: form });
  const body = new Uint8Array(await draft.arrayBuffer());
  const sized: Record<string, string> = withLength ? { "content-length": String(body.length) } : {};
  return new Request("http://localhost:3000/api/c/c1/m/1/uploads", {
    method: "POST",
    headers: { host: "localhost:3000", "x-study-upload": "1", "content-type": draft.headers.get("content-type")!, ...sized, ...headers },
    body,
  });
}

const jsonPost = (body: unknown) =>
  new Request("http://localhost:3000/api/c/c1/m/1/x", { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body) });

async function upload(bytes: Uint8Array, filename = "IMG_0001.png", e = env()) {
  const res = await uploadAction(await uploadRequest(bytes, filename), COURSE, "1", e);
  const body = (await res.json()) as { upload?: { file: string; minutes_late: number | null }; checklist?: Checklist; error?: string };
  return { status: res.status, ...body };
}

type ReadingsJson = { readings: object[] };
const readingSet = (readings: object[]) => ({ schema_version: 1, exam_id: EXAM_ID, page_report: { expected_pages: 2, missing: [], duplicate: [], foreign: [] }, readings });

/** "Read my answers" with a stand-in reader that writes `readings` as readings.json, as the real one does. */
async function readWithStub(set: ReadingsJson) {
  const readMock = async () => {
    await writeGenerated(openWorkspace(courseDir), "mock-1/readings.json", JSON.stringify(set));
    return ok(null);
  };
  const res = await readAction(jsonPost({}), COURSE, "1", env({ study: { readMock } }));
  expect(res.status).toBe(202);
  return finished(((await res.json()) as { id: string }).id);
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
    expect((await uploadAction(await uploadRequest(photo, "p.png", { origin: "http://evil.example" }), COURSE, "1", env())).status).toBe(403);
    expect((await uploadAction(await uploadRequest(photo, "p.png", { "sec-fetch-site": "cross-site" }), COURSE, "1", env())).status).toBe(403);
    const withHeader = await uploadRequest(photo, "p.png");
    const noHeader = new Request(withHeader.url, { method: "POST", headers: [...withHeader.headers].filter(([k]) => k !== "x-study-upload"), body: await withHeader.arrayBuffer() });
    expect((await uploadAction(noHeader, COURSE, "1", env())).status).toBe(403);
    // A mock number or course that escapes is refused.
    expect((await uploadAction(await uploadRequest(photo, "p.png"), COURSE, "../1", env())).status).toBe(404);
    expect((await uploadAction(await uploadRequest(photo, "p.png"), "..", "1", env())).status).toBe(404);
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
    await readWithStub(
      readingSet([
        { number: 1, state: "unreadable", transcription: null, selected_option: null, confidence: 0.2, page: 1 },
        { number: 2, state: "answered", transcription: "Because it halves.", selected_option: null, confidence: 0.95, page: 2 },
      ]),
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
    await readWithStub(readingSet([]));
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

  it("uploads are checked at the door: size needs a content-length, PDFs and undecodable pictures are refused", async () => {
    const photo = await pagePhoto(EXAM_ID, 1);
    expect((await uploadAction(await uploadRequest(photo, "p.png", {}, false), COURSE, "1", env())).status).toBe(411);
    const big = await uploadAction(await uploadRequest(photo, "p.png", { "content-length": String(30 * 1024 * 1024) }), COURSE, "1", env());
    expect(big.status).toBe(413);
    const pdf = await upload(new TextEncoder().encode("%PDF-1.7\n1 0 obj\n"), "scan.pdf");
    expect(pdf.status).toBe(415);
    expect(pdf.error).toBe("PDFs can't be read yet — take a photo of each page instead");
    // A PNG header with nothing decodable after it.
    const broken = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(200).fill(7)]);
    expect((await upload(broken, "broken.png")).status).toBe(415);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(200).fill(1)]);
    expect((await upload(jpeg, "broken.jpg")).status).toBe(415);
    expect(existsSync(path.join(mockDir, "uploads")) ? (await readdir(path.join(mockDir, "uploads"))).filter((f) => f !== "index.json") : []).toEqual([]);
    // A good photo still goes in.
    expect((await upload(photo)).status).toBe(200);
  });

  it("photos changed after reading: stale readings cannot be reviewed or graded until read again", async () => {
    await upload(await pagePhoto(EXAM_ID, 1));
    await upload(await pagePhoto(EXAM_ID, 2));
    const unsureSet = readingSet([
      { number: 1, state: "unreadable", transcription: null, selected_option: null, confidence: 0.2, page: 1 },
      { number: 2, state: "answered", transcription: "x", selected_option: null, confidence: 0.9, page: 2 },
    ]);
    await readWithStub(unsureSet);
    expect((await submitPage(root, COURSE, "1"))!.stale).toBe(false);
    expect((await reviewPage(root, COURSE, "1"))!.stale).toBe(false);

    const extra = await upload(await pagePhoto(EXAM_ID, 1));
    expect((await submitPage(root, COURSE, "1"))!.stale).toBe(true);
    expect((await reviewPage(root, COURSE, "1"))!.stale).toBe(true);
    const gradeMock = vi.fn(async () => ok(null));
    expect((await gradeAction(jsonPost({}), COURSE, "1", env({ study: { gradeMock } }))).status).toBe(409);
    expect((await confirmAction(jsonPost({ readings: [{ number: 1, state: "blank" }] }), COURSE, "1", env({ study: { gradeMock } }))).status).toBe(409);
    expect(gradeMock).not.toHaveBeenCalled();

    // Removing the extra photo brings back the set that was read.
    await removeUploadAction(jsonPost({ file: extra.upload!.file }), COURSE, "1", env());
    expect((await submitPage(root, COURSE, "1"))!.stale).toBe(false);
    // A failed read does not count as reading the new set.
    await upload(await pagePhoto(EXAM_ID, 2));
    const failing = await readAction(jsonPost({}), COURSE, "1", env({ study: { readMock: async () => err("model down", 502) } }));
    expect((await finished(((await failing.json()) as { id: string }).id)).status).toBe("failed");
    expect((await submitPage(root, COURSE, "1"))!.stale).toBe(true);
    // Reading again clears it, and grading is allowed (also after grading).
    await readWithStub(readingSet([unsureSet.readings[0]!, unsureSet.readings[1]!].map((r) => ({ ...r, confidence: 0.9, state: "answered", transcription: "y", selected_option: null }))));
    expect((await submitPage(root, COURSE, "1"))!.stale).toBe(false);
    expect((await gradeAction(jsonPost({}), COURSE, "1", env({ study: { gradeMock } }))).status).toBe(202);
  });

  it("the mock counts as submitted only while photos are uploaded", async () => {
    const photo = await upload(await pagePhoto(EXAM_ID, 1));
    expect((await mockSummary(mockDir, 1))!.status).toBe("submitted");
    await removeUploadAction(jsonPost({ file: photo.upload!.file }), COURSE, "1", env());
    expect((await mockSummary(mockDir, 1))!.status).toBe("ready");
  });

  it("a picture whose header declares a huge size is refused before it is decoded", async () => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body));
      return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(30_000, 0); // 30000 x 30000 = 900 megapixels
    ihdr.writeUInt32BE(30_000, 4);
    ihdr.set([8, 2, 0, 0, 0], 8);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.alloc(64))), chunk("IEND", Buffer.alloc(0))]);
    const res = await upload(new Uint8Array(png), "huge.png");
    expect(res.status).toBe(415);
    expect(res.error).toMatch(/too large/i);
    expect(existsSync(path.join(mockDir, "uploads")) ? (await readdir(path.join(mockDir, "uploads"))).filter((f) => f !== "index.json") : []).toEqual([]);
  });

  it("a HEIC whose size box declares a huge picture, or has none, is refused before decoding", async () => {
    const box = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(8 + data.length);
      return Buffer.concat([len, Buffer.from(type, "ascii"), data]);
    };
    const ftyp = box("ftyp", Buffer.concat([Buffer.from("heic"), Buffer.alloc(4), Buffer.from("mif1heic")]));
    const ispe = Buffer.alloc(12);
    ispe.writeUInt32BE(20_000, 4);
    ispe.writeUInt32BE(20_000, 8);
    const huge = await upload(new Uint8Array(Buffer.concat([ftyp, box("meta", box("ispe", ispe))])), "huge.heic");
    expect(huge.status).toBe(415);
    expect(huge.error).toMatch(/too large/i);
    const noSize = await upload(new Uint8Array(Buffer.concat([ftyp, box("meta", Buffer.alloc(16))])), "odd.heic");
    expect(noSize.status).toBe(415);
  });

  it("a running job for mock 2 does not disable mock 1's buttons", async () => {
    const mock2 = path.join(courseDir, "study", "mock-2");
    await mkdir(mock2, { recursive: true });
    await writeFile(path.join(mock2, "exam.json"), JSON.stringify({ ...exam, id: "ex-sub2" }));
    await upload(await pagePhoto(EXAM_ID, 1));
    // Mock 2 gets a photo and a read job that stays running until released.
    const req = await uploadRequest(await pagePhoto("ex-sub2", 1), "p.png");
    expect((await uploadAction(req, COURSE, "2", env())).status).toBe(200);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const res = await readAction(jsonPost({}), COURSE, "2", env({ study: { readMock: async () => (await held, ok(null)) } }));
    expect(res.status).toBe(202);
    const id = ((await res.json()) as { id: string }).id;
    expect(jobStatus(courseDir, id).data).toMatchObject({ status: "running", n: 2 });
    expect((await submitPage(root, COURSE, "1"))!.job).toBeNull();
    expect((await reviewPage(root, COURSE, "1"))!.job).toBeNull();
    expect((await submitPage(root, COURSE, "2"))!.job).toMatchObject({ id, status: "running" });
    release();
    await finished(id);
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
