import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { examBlocks, examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { paginate } from "@/lib/render/paginate";
import { decodeQr, parseQrPayload, qrPayload, qrSvg } from "@/lib/render/qr";
import { ExamSchema } from "@/lib/schemas";
import type { AnswerKey, LayoutManifest } from "@/lib/schemas";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

describe("QR codes", () => {
  it("formats and parses the page payload", () => {
    expect(parseQrPayload(qrPayload("ex-abc123", 2, 3))).toEqual({ exam_id: "ex-abc123", page: 2, page_count: 3 });
    expect(parseQrPayload("hello")).toBeNull();
    expect(parseQrPayload("MTS1:ex-abc123:4/3")).toBeNull();
  });

  it("decodes the code it draws", async () => {
    const payload = qrPayload("ex-abc123", 2, 3);
    const png = await sharp(Buffer.from(await qrSvg(payload)), { density: 300 })
      .resize(150)
      .extend({ top: 200, bottom: 40, left: 300, right: 40, background: "#ffffff" })
      .flatten({ background: "#ffffff" })
      .png()
      .toBuffer();
    expect(await decodeQr(new Uint8Array(png))).toBe(payload);
  });

  it("returns null when there is no code", async () => {
    const blank = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#ffffff" } }).png().toBuffer();
    expect(await decodeQr(new Uint8Array(blank))).toBeNull();
  });
});

describe("paginate", () => {
  const block = (height: number, keepWithNext = false) => ({ height, keepWithNext });

  it("fills pages greedily", () => {
    expect(paginate([block(300), block(300), block(300)], { first: 700, rest: 700 })).toEqual([[0, 1], [2]]);
  });

  it("moves a header that would end a page to the next page with its question", () => {
    expect(paginate([block(300), block(300), block(50, true), block(300)], { first: 700, rest: 700 })).toEqual([[0, 1], [2, 3]]);
  });

  it("gives a block taller than a page a page of its own", () => {
    expect(paginate([block(300), block(900), block(300)], { first: 700, rest: 700 })).toEqual([[0], [1], [2]]);
  });

  it("uses the smaller first-page capacity", () => {
    expect(paginate([block(300), block(300)], { first: 500, rest: 700 })).toEqual([[0], [1]]);
  });
});

describe("examHtml", () => {
  const exam = mcExam(3);
  const key: AnswerKey = {
    schema_version: 1,
    exam_id: exam.id,
    entries: exam.questions.map((q) => ({ number: q.number, answer: { kind: "option", label: "B" }, reference_solution_md: `SECRET-SOLUTION-${q.number}`, rubric: null, common_mistakes: ["SECRET-MISTAKE"] })),
  };

  it("prints the questions and options and nothing from the key", () => {
    const html = examHtml(exam, LETTER_LAYOUT, {});
    expect(key.entries.length).toBe(3);
    expect(html).not.toContain("SECRET");
    for (const label of ["A.", "B.", "C.", "D."]) expect(html).toContain(label);
    expect(html).toContain(exam.questions[0]!.prompt_md);
  });

  it("marks one measurable block per section header and question", () => {
    const html = examHtml(exam, LETTER_LAYOUT, {});
    expect(html.match(/data-block="/g)).toHaveLength(4);
    expect(examBlocks(exam).map((b) => [b.kind, b.keepWithNext])).toEqual([["section", true], ["question", false], ["question", false], ["question", false]]);
  });

  it("renders LaTeX and escapes HTML written by a model", () => {
    const tricky = ExamSchema.parse({
      ...exam,
      questions: [{ ...exam.questions[0]!, prompt_md: 'Solve $x^2 = 4$. <script>alert(1)</script><img src="http://example.org/x.png"> ![pic](http://example.org/y.png)' }],
      total_points: 1,
    });
    const html = examHtml(tricky, LETTER_LAYOUT, {});
    expect(html).toContain("katex");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toMatch(/<img[^>]+example\.org/);
  });

  it("lays out fixed pages with a QR code and a page footer", () => {
    const html = examHtml(exam, LETTER_LAYOUT, { pages: [[0, 1], [2, 3]], qr: ["<svg id=qr1></svg>", "<svg id=qr2></svg>"] });
    expect(html.match(/class="page"/g)).toHaveLength(2);
    expect(html).toContain("Page 1 of 2");
    expect(html).toContain("Page 2 of 2");
    expect(html).toContain("<svg id=qr2></svg>");
  });

  it("draws simulated marks: a circled option and handwriting", () => {
    const html = examHtml(exam, LETTER_LAYOUT, { marks: { 1: { option: "C" }, 2: { text: "Mitochondrion" } } });
    expect(html).toMatch(/class="mark-circle"/);
    expect(html).toContain("Mitochondrion");
    expect(html).toMatch(/class="handwriting"/);
  });

  it("maps a manifest back to block indices, each section header with its first question", () => {
    const manifest = {
      paper_size: "letter",
      unit: "pt",
      page_count: 2,
      pages: [
        { page: 1, qr_payload: "p1", questions: [{ number: 1, answer_boxes: [] }, { number: 2, answer_boxes: [] }] },
        { page: 2, qr_payload: "p2", questions: [{ number: 3, answer_boxes: [] }] },
      ],
    } satisfies LayoutManifest;
    expect(pagesFromManifest(exam, manifest)).toEqual([[0, 1, 2], [3]]);
  });
});
