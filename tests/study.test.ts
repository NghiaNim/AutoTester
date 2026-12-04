import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderFilledPages, simulateResponses } from "@/evals/lib/simulate-submission";
import { chromePath } from "@/lib/render/chrome";
import { AnswerKeySchema, GradeReportSchema, ReadingSetSchema, RenderedExamSchema, StyleProfileSchema, isObjectiveType } from "@/lib/schemas";
import type { AnswerKey, RenderedExam, StyleProfile } from "@/lib/schemas";
import { exam, grade, key, prep } from "@/lib/study/commands";
import type { FakeReply } from "./helpers/fake-llm";
import { makeCourse, studyIo } from "./helpers/study-course";

const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8")) as unknown;
const mockFile = (dir: string, n: number, name: string) => path.join(dir, "study", `mock-${n}`, name);
const textOf = (request: { user: { type: string; text?: string }[] }) => request.user.map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n");

describe.skipIf(chromePath() === null)("study, end to end and offline", () => {
  let cleanup: () => Promise<void> = async () => undefined;
  afterAll(async () => cleanup());

  const state = {
    dir: "",
    photos: "",
    mock1: undefined as RenderedExam | undefined,
    mock2: undefined as RenderedExam | undefined,
    answers: undefined as AnswerKey | undefined,
    pagesPresent: [] as number[],
    expectedTotal: 0,
    result: undefined as Awaited<ReturnType<typeof grade>> | undefined,
    reads: () => 0,
    io: undefined as ReturnType<typeof studyIo> | undefined,
  };

  beforeAll(async () => {
    const made = await makeCourse();
    cleanup = made.cleanup;
    state.dir = made.dir;

    // A perfect reader: reports exactly the simulated pen marks of the questions on the page it is shown.
    let simulated: Record<number, { option?: string; text?: string } | null> = {};
    const extra: Record<string, FakeReply> = {
      page_reading: (request) => ({
        questions: [...textOf(request).matchAll(/Question (\d+)/g)].map((m) => {
          const number = Number(m[1]);
          const mark = simulated[number];
          return mark ? { number, state: "answered", selected_option: mark.option ?? null, transcription: mark.text ?? null, confidence: 0.95 } : { number, state: "blank", selected_option: null, transcription: null, confidence: 0.95 };
        }),
      }),
      // A generous grader: every criterion of an answered open question earns its full points.
      open_grade: (request) => ({
        criteria: [...textOf(request).matchAll(/^Step \d+: (.+) \((\d+(?:\.\d+)?) points\)$/gm)].map((m) => ({ criterion_name: m[1]!, level: null, points_earned: Number(m[2]), reasoning: "complete" })),
        feedback: "FAKE-GRADER-FEEDBACK",
        confidence: 0.9,
      }),
    };
    const io = studyIo(extra);
    state.io = io;
    state.reads = () => io.llm.requests.filter((r) => r.schema_name === "page_reading").length;

    expect((await prep(state.dir, io.io, {})).error).toBeNull();
    expect((await exam(state.dir, io.io, {})).error).toBeNull();
    expect((await exam(state.dir, io.io, {})).error).toBeNull();
    expect((await key(state.dir, 1, io.io)).error).toBeNull();

    const style = StyleProfileSchema.parse(await readJson(path.join(state.dir, "study", "style.json"))) as StyleProfile;
    state.mock1 = RenderedExamSchema.parse(await readJson(mockFile(state.dir, 1, "exam.json")));
    state.mock2 = RenderedExamSchema.parse(await readJson(mockFile(state.dir, 2, "exam.json")));
    state.answers = AnswerKeySchema.parse(await readJson(mockFile(state.dir, 1, "key.json")));

    const sim = simulateResponses(state.mock1, state.answers);
    simulated = sim.responses;
    const filled = await renderFilledPages(state.mock1, style.layout, sim.responses);
    expect(filled.error).toBeNull();
    const pages = filled.data!;
    expect(pages.length).toBeGreaterThanOrEqual(3);

    // Page 2 is never photographed; page 1 is photographed twice.
    state.photos = path.join(state.dir, "photos");
    await mkdir(state.photos);
    const sent = [...pages.filter((p) => p.name !== "page-2.png"), { ...pages[0]!, name: "page-1-again.png" }];
    for (const file of sent) await writeFile(path.join(state.photos, file.name), file.bytes);
    state.pagesPresent = state.mock1.layout_manifest.pages.map((p) => p.page).filter((p) => p !== 2);

    // What the simulated student earns on the pages that were handed in: objective marks by the key, open answers by the generous grader.
    const onPresentPage = new Set(state.mock1.layout_manifest.pages.filter((p) => state.pagesPresent.includes(p.page)).flatMap((p) => p.questions.map((q) => q.number)));
    for (const q of state.mock1.questions) {
      const mark = sim.responses[q.number];
      if (!onPresentPage.has(q.number) || !mark) continue;
      if (!isObjectiveType(q.type)) state.expectedTotal += q.points;
      else if (mark.option === (state.answers.entries[q.number - 1]!.answer as { label?: string }).label) state.expectedTotal += q.points;
    }

    state.result = await grade(state.dir, 1, [state.photos], io.io);
  }, 600_000);

  it(
    "prep, exam, exam, key and grade run offline; the report totals the simulated points and lists the missing and duplicate pages",
    async () => {
      const { dir, mock1, mock2, result } = state;
      // The second mock is a different test.
      expect(mock2!.id).not.toBe(mock1!.id);
      const first = new Set(mock1!.questions.map((q) => q.prompt_md));
      for (const q of mock2!.questions) expect(first.has(q.prompt_md)).toBe(false);
      expect(existsSync(mockFile(dir, 1, "key.pdf"))).toBe(true);

      expect(result!.error).toBeNull();
      expect(result!.data!.max).toBe(mock1!.total_points);
      expect(result!.data!.total).toBeCloseTo(state.expectedTotal, 6);
      for (const file of ["readings.json", "grade.json", "report.html", "key.pdf"]) expect(existsSync(mockFile(dir, 1, file))).toBe(true);
      expect(existsSync(path.resolve(dir, result!.data!.report))).toBe(true);
      expect(path.basename(result!.data!.report)).toBe("report.html");

      const readings = ReadingSetSchema.parse(await readJson(mockFile(dir, 1, "readings.json")));
      expect(readings.page_report).toMatchObject({ expected_pages: mock1!.layout_manifest.page_count, missing: [2], duplicate: [1], foreign: [] });
      const report = GradeReportSchema.parse(await readJson(mockFile(dir, 1, "grade.json")));
      expect(report.total_points).toBeCloseTo(state.expectedTotal, 6);
      // Questions on the missing page are unreadable and score 0.
      for (const q of mock1!.layout_manifest.pages[1]!.questions) {
        expect(readings.readings[q.number - 1]).toMatchObject({ state: "unreadable" });
        expect(report.questions[q.number - 1]!.points).toBe(0);
      }

      const html = await readFile(mockFile(dir, 1, "report.html"), "utf8");
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<[^>]+>/g, " ");
      expect(text).toMatch(/missing/i);
      expect(text).toMatch(/page 2/i);
      expect(text).toMatch(/duplicate/i);
      expect(text).toMatch(/page 1/i);
      expect(html).toContain("FAKE-GRADER-FEEDBACK");
    },
    60_000,
  );

  it("the open grader sees the page photo of an answered open question", () => {
    const open = state.io!.llm.requests.filter((r) => r.schema_name === "open_grade");
    expect(open.length).toBeGreaterThan(0);
    for (const r of open) expect(r.user.some((p) => p.type === "image")).toBe(true);
  });

  it(
    "an owner-edited readings.json is reused and the photos are not read again",
    async () => {
      const { dir, mock1, answers, io } = state;
      const file = mockFile(dir, 1, "readings.json");
      const readings = ReadingSetSchema.parse(await readJson(file));
      // Blank out a multiple choice question the student got right, as an owner correcting a misread would.
      const target = mock1!.questions.find((q) => q.options && readings.readings[q.number - 1]!.state === "answered" && readings.readings[q.number - 1]!.selected_option === (answers!.entries[q.number - 1]!.answer as { label?: string }).label)!;
      expect(target).toBeDefined();
      readings.readings[target.number - 1] = { number: target.number, state: "blank", transcription: null, selected_option: null, confidence: 1, page: readings.readings[target.number - 1]!.page };
      await writeFile(file, JSON.stringify(readings, null, 2));

      const before = state.reads();
      const again = await grade(dir, 1, [state.photos], io!.io);
      expect(again.error).toBeNull();
      expect(state.reads()).toBe(before);
      // The photos were given again, so the grader still sees them (a rerun's open_grade requests are served from the same fake).
      expect(state.io!.llm.requests.filter((r) => r.schema_name === "open_grade").every((r) => r.user.some((p) => p.type === "image"))).toBe(true);
      expect(again.data!.total).toBeCloseTo(state.expectedTotal - target.points, 6);
      expect((await readdir(state.photos)).length).toBeGreaterThan(0);
    },
    60_000,
  );

  it("grade for a mock that does not exist is an error", async () => {
    const result = await grade(state.dir, 9, [state.photos], state.io!.io);
    expect(result.error).not.toBeNull();
  });
});
