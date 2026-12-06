import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderExam } from "@/lib/pipeline";
import { chromePath, screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { qrSvg } from "@/lib/render/qr";
import { AnswerKeySchema } from "@/lib/schemas";
import type { AnswerKey, RenderedExam } from "@/lib/schemas";
import { keyLeaks, layoutProblems, leftoverMarkup, pageCountProblems, pageSizeProblems, qrProblems } from "../evals/lib/print-checks";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

async function pdfOf(sizes: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const size of sizes) doc.addPage(size);
  return doc.save();
}

const longSentence = "The mitochondrion produces most of the cell's usable energy through oxidative phosphorylation";

function keyFor(exam: RenderedExam, reference: string): AnswerKey {
  return AnswerKeySchema.parse({
    schema_version: 1,
    exam_id: exam.id,
    entries: exam.questions.map((q) => ({
      number: q.number,
      answer: { kind: "option", label: "A" },
      reference_solution_md: q.number === 1 ? reference : "Short.",
      rubric: null,
      common_mistakes: [],
    })),
  });
}

describe("page size", () => {
  it("A4 and Letter pass; a 500×500 page fails", async () => {
    expect(await pageSizeProblems(await pdfOf([[612, 792]]), "letter")).toEqual([]);
    expect(await pageSizeProblems(await pdfOf([[595.28, 841.89], [595.5, 842]]), "a4")).toEqual([]);
    const problems = await pageSizeProblems(await pdfOf([[612, 792], [500, 500]]), "letter");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("page 2");
  });
});

describe("page count", () => {
  it("the PDF must have as many pages as the layout manifest says", async () => {
    expect(await pageCountProblems(await pdfOf([[612, 792], [612, 792]]), 2)).toEqual([]);
    expect(await pageCountProblems(await pdfOf([[612, 792], [612, 792], [612, 792]]), 2)).toEqual(["the PDF has 3 pages; the layout manifest says 2"]);
    expect(await pageCountProblems(await pdfOf([[612, 792]]), 2)).toEqual(["the PDF has 1 page; the layout manifest says 2"]);
  });
});

describe("leftover markup", () => {
  it("flags `$\\frac{1}{2$` and `**bold**` but not `$2.00 to $2.50`", () => {
    expect(leftoverMarkup("It costs $2.00 to $2.50 per unit.")).toEqual([]);
    expect(leftoverMarkup("Half is $\\frac{1}{2$ of it.").length).toBeGreaterThan(0);
    expect(leftoverMarkup("This is **bold** text").length).toBeGreaterThan(0);
    expect(leftoverMarkup("Compute $x^2$ now").length).toBeGreaterThan(0);
  });
});

describe("leftover markup, blanks and identifiers", () => {
  it("the ____ is and def __init__(self): are not markup", () => {
    expect(leftoverMarkup("The powerhouse of the cell is the ____.")).toEqual([]);
    expect(leftoverMarkup("The human body has ______ bones.")).toEqual([]);
    expect(leftoverMarkup("def __init__(self):")).toEqual([]);
  });
});

describe("key leaks", () => {
  const exam = { ...mcExam(3), layout_manifest: { paper_size: "letter", unit: "pt", page_count: 1, pages: [{ page: 1, qr_payload: "MTS1:ex-test123:1/1", questions: [] }] } } as unknown as RenderedExam;

  it("a reference-solution sentence in the student text is a leak; a 5-word overlap is not", () => {
    const key = keyFor(exam, `${longSentence}. Then more.`);
    expect(keyLeaks(exam, key, `Question 1. ${longSentence}.`).length).toBeGreaterThan(0);
    expect(keyLeaks(exam, key, "The mitochondrion produces most of the")).toEqual([]);
    expect(keyLeaks(exam, key, "Nothing relevant here.")).toEqual([]);
  });

  it("a solution restating its own stem is not a leak, a different solution sentence still is", () => {
    const stem = "Explain in detail why the mitochondrion is often called the powerhouse of the cell";
    const restating = { ...exam, questions: exam.questions.map((q, i) => (i === 0 ? { ...q, prompt_md: `${stem}.` } : q)) } as unknown as RenderedExam;
    const key = keyFor(restating, `${stem}. ${longSentence}.`);
    expect(keyLeaks(restating, key, `1. ${stem}.`)).toEqual([]);
    expect(keyLeaks(restating, key, `1. ${stem}. ${longSentence}.`)).toHaveLength(1);
  });

  it("a solution sentence printed in another question's stem is a leak; in its own stem it is not", () => {
    const stem = "Explain in detail why the mitochondrion is often called the powerhouse of the cell";
    const withStem = (n: number) => ({ ...exam, questions: exam.questions.map((q) => (q.number === n ? { ...q, prompt_md: `${stem}.` } : q)) }) as unknown as RenderedExam;
    const own = withStem(1);
    expect(keyLeaks(own, keyFor(own, `${stem}.`), `${stem}.`)).toEqual([]);
    const other = withStem(3);
    expect(keyLeaks(other, keyFor(other, `${stem}.`), `${stem}.`)).toHaveLength(1);
  });

  it("a RenderedExam carrying an `answer` property is a leak", () => {
    const key = keyFor(exam, "Short.");
    expect(keyLeaks(exam, key, "")).toEqual([]);
    const tainted = { ...exam, questions: exam.questions.map((q, i) => (i === 0 ? { ...q, answer: { kind: "option", label: "A" } } : q)) } as unknown as RenderedExam;
    expect(keyLeaks(tainted, key, "").join(" ")).toContain("answer");
  });
});

describe.skipIf(chromePath() === null)("printed pages", () => {
  it(
    "a question whose options sit on another page is reported split; a whole question is not",
    async () => {
      const page = (n: number, body: string) => `<div class="page" data-page="${n}"><div class="page-body">${body}</div></div>`;
      const whole = `<!doctype html><body>${page(1, '<div data-block="0" data-q="1" class="question">Stem<div class="answer-area" data-q="1">A</div></div>')}</body>`;
      const split = `<!doctype html><body>${page(1, '<div data-block="0" data-q="1" class="question">Stem</div>')}${page(2, '<div class="answer-area" data-q="1">A. options</div>')}</body>`;
      const result = await withChrome(async (browser) => ({ good: await layoutProblems(whole, browser), bad: await layoutProblems(split, browser) }));
      expect(result.error).toBeNull();
      expect(result.data!.good).toEqual([]);
      expect(result.data!.bad.join(" ")).toContain("question 1: question is split across pages 1 and 2");
    },
    120_000,
  );

  it(
    "QR problems are empty for a correctly printed exam and name the page for a wrong payload",
    async () => {
      const result = await renderExam(mcExam(20), LETTER_LAYOUT);
      const { exam } = result.data!;
      const manifest = exam.layout_manifest;
      const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
      const shots = await withChrome((browser) => screenshotPages(examHtml(exam, LETTER_LAYOUT, { pages: pagesFromManifest(exam, manifest), qr }), 150, browser));
      const pngs = shots.data!;
      expect(await qrProblems(pngs, exam)).toEqual([]);
      const wrong = { ...exam, layout_manifest: { ...manifest, pages: manifest.pages.map((p, i) => (i === 1 ? { ...p, qr_payload: "MTS1:other:2/2" } : p)) } };
      const problems = await qrProblems(pngs, wrong);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain("page 2");
    },
    120_000,
  );

  it(
    "a stem with a full-page box taller than the page is reported clipped",
    async () => {
      const base = mcExam(2);
      const exam = {
        ...base,
        questions: base.questions.map((q, i) =>
          i === 0
            ? { ...q, type: "short_answer" as const, options: null, prompt_md: Array.from({ length: 40 }, (_, k) => `Sentence ${k} of a very long stem that keeps going and going.`).join(" "), answer_space: { kind: "full_page" as const, lines: 0 } }
            : q,
        ),
      };
      const html = examHtml(exam, LETTER_LAYOUT, { pages: [[0, 1]], qr: [""] });
      const ok = examHtml(mcExam(2), LETTER_LAYOUT, { pages: [[0, 1]], qr: [""] });
      const clipped = await withChrome(async (browser) => ({ bad: await layoutProblems(html, browser), good: await layoutProblems(ok, browser) }));
      expect(clipped.error).toBeNull();
      expect(clipped.data!.bad.length).toBeGreaterThan(0);
      expect(clipped.data!.good).toEqual([]);
    },
    120_000,
  );

  it(
    "an exam of tall blank answer spaces paginates without clipping",
    async () => {
      const base = mcExam(6);
      const exam = { ...base, questions: base.questions.map((q) => ({ ...q, type: "short_answer" as const, options: null, answer_space: { kind: "blank" as const, lines: 8 } })) };
      const result = await renderExam(exam, LETTER_LAYOUT);
      expect(result.error).toBeNull();
      const done = result.data!.exam;
      expect(done.layout_manifest.pages.length).toBeGreaterThan(1);
      const html = examHtml(done, LETTER_LAYOUT, { pages: pagesFromManifest(done, done.layout_manifest), qr: done.layout_manifest.pages.map(() => "") });
      const problems = await withChrome((browser) => layoutProblems(html, browser));
      expect(problems.data).toEqual([]);
    },
    120_000,
  );
});
