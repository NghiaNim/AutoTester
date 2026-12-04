import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromePath } from "@/lib/render/chrome";
import { parseArgs } from "@/lib/study/args";
import { sheet } from "@/lib/study/commands";
import { sheetCsv, sheetRows } from "@/lib/study/score-sheet";
import { RenderedExamSchema } from "@/lib/schemas";
import type { RenderedExam } from "@/lib/schemas";
import { FAKE_STYLE, makeCourse, studyIo } from "./helpers/study-course";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

/** Two multiple choice questions (1 point each) and one short answer worth 5 with parts (a) 2 and (b) 3. */
function exam(): RenderedExam {
  const base = mcExam(3);
  const questions = base.questions.map((q, i) =>
    i < 2
      ? q
      : { ...q, type: "short_answer" as const, options: null, points: 5, answer_space: { kind: "lines" as const, lines: 4 }, parts: [{ label: "(a)", prompt_md: "First.", points: 2 }, { label: "(b)", prompt_md: "Second.", points: 3 }] },
  );
  return RenderedExamSchema.parse({
    ...base,
    questions,
    total_points: 7,
    layout_manifest: { paper_size: "letter", unit: "pt", page_count: 1, pages: [{ page: 1, qr_payload: "x", questions: [] }] },
  });
}

describe("score sheet", () => {
  it("the sheet lists every question and part with its points and sums to the exam total", () => {
    const e = exam();
    const rows = sheetRows(e, { ...LETTER_LAYOUT, number_format: "Q1." });
    expect(rows).toEqual([
      { question: "Q1.", part: "", max_points: 1 },
      { question: "Q2.", part: "", max_points: 1 },
      { question: "Q3.", part: "(a)", max_points: 2 },
      { question: "Q3.", part: "(b)", max_points: 3 },
    ]);
    expect(rows.reduce((t, r) => t + r.max_points, 0)).toBe(e.total_points);
    expect(sheetCsv(rows)).toBe("question,part,max_points,your_points,notes\r\nQ1.,,1,,\r\nQ2.,,1,,\r\nQ3.,(a),2,,\r\nQ3.,(b),3,,\r\n");
  });

  it("the sheet command writes score-sheet.csv and a PDF with no model calls", async () => {
    const made = await makeCourse();
    cleanups.push(made.cleanup);
    const mock = path.join(made.dir, "study", "mock-1");
    await mkdir(mock, { recursive: true });
    await writeFile(path.join(mock, "exam.json"), JSON.stringify(exam()));
    await writeFile(path.join(made.dir, "study", "style.json"), JSON.stringify({ ...FAKE_STYLE, layout: LETTER_LAYOUT }));
    const { io } = studyIo();
    const result = await sheet(made.dir, 1, io);
    expect((await readFile(path.join(mock, "score-sheet.csv"), "utf8")).split("\r\n")[0]).toBe("question,part,max_points,your_points,notes");
    if (chromePath() === null) {
      expect(result.error).toContain("Chrome");
      return;
    }
    expect(result.error).toBeNull();
    const pdf = await readFile(path.join(mock, "score-sheet.pdf"));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  }, 60_000);

  it("parseArgs accepts sheet with a mock number", () => {
    expect(parseArgs(["sheet", "c", "2"])).toMatchObject({ command: "sheet", course: "c", n: 2 });
    expect(() => parseArgs(["sheet", "c"])).toThrow(/mock number/);
  });
});
