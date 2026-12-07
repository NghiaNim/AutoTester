import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { examBlocks, examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { paginate } from "@/lib/render/paginate";
import { decodeQr, parseQrPayload, qrPayload, qrSvg } from "@/lib/render/qr";
import { ExamSchema } from "@/lib/schemas";
import type { AnswerKey, Exam, LayoutManifest } from "@/lib/schemas";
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

/** Multi-section v2 exam: `sizes[i]` questions in section i; every third question has two box parts (i) 3 + (ii) 4. */
function sectionedExam(sizes: number[], opts: { parts?: boolean; general_instructions?: string } = {}): Exam {
  const parts = opts.parts ?? true;
  let n = 0;
  const questions = sizes.flatMap((size, s) =>
    Array.from({ length: size }, () => {
      n += 1;
      const withParts = parts && n % 3 === 0;
      return {
        number: n,
        section_id: `s${s + 1}`,
        type: withParts ? "worked_problem" : "multiple_choice",
        prompt_md: `Stem ${n}: explain the idea behind item ${n} of the unit in a few sentences.`,
        options: withParts ? null : ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Option ${label} for ${n}` })),
        matching: null,
        parts: withParts
          ? [
              { label: "(i)", prompt_md: `PART-I-PROMPT-${n} state the definition`, points: 3 },
              { label: "(ii)", prompt_md: `PART-II-PROMPT-${n} give an example`, points: 4 },
            ]
          : null,
        points: withParts ? 7 : 1,
        answer_space: withParts ? { kind: "box", lines: 8 } : { kind: "mark_option", lines: 0 },
        topic_id: "t1",
        source_chunk_ids: [],
      };
    }),
  );
  return ExamSchema.parse({
    schema_version: 1,
    id: "ex-parts1",
    title: "Parts quiz",
    version: 1,
    general_knowledge: false,
    time_limit_minutes: 60,
    general_instructions: opts.general_instructions ?? "",
    total_points: questions.reduce((t, q) => t + q.points, 0),
    sections: sizes.map((_, s) => ({ id: `s${s + 1}`, title: `Section ${s + 1}`, instructions: "" })),
    questions,
  });
}

describe("examHtml with parts", () => {
  // Questions 1 and 2 are multiple choice; question 3 is a box question with parts (i) 3 and (ii) 4 points.
  const exam = sectionedExam([3]);
  const partsQuestion = exam.questions[2]!;

  it("a question with parts prints each part's label and prompt", () => {
    const html = examHtml(exam, LETTER_LAYOUT, {});
    expect(html.match(/class="part"/g)).toHaveLength(2);
    const stem = html.indexOf("Stem 3");
    const one = html.indexOf("PART-I-PROMPT-3");
    const two = html.indexOf("PART-II-PROMPT-3");
    expect(stem).toBeGreaterThan(-1);
    expect(one).toBeGreaterThan(stem);
    expect(one).toBeGreaterThan(-1);
    expect(two).toBeGreaterThan(one);
    expect(html).toMatch(/<(b|strong)[^>]*>\s*\(i\)\s*<\/(b|strong)>/);
    expect(html).toMatch(/<(b|strong)[^>]*>\s*\(ii\)\s*<\/(b|strong)>/);
    expect(partsQuestion.parts).toHaveLength(2);
  });

  it("part_points with_question prints (3+4 points)", () => {
    const html = examHtml(exam, { ...LETTER_LAYOUT, part_points: "with_question" }, {});
    expect(html).toContain("(3+4 points)");
    expect(html).not.toContain("[3 points]");
  });

  it("part_points with_parts prints [3 points] beside part (i)", () => {
    const html = examHtml(exam, { ...LETTER_LAYOUT, part_points: "with_parts" }, {});
    const two = html.indexOf("PART-II-PROMPT-3");
    const three = html.indexOf("[3 points]");
    const four = html.indexOf("[4 points]");
    expect(three).toBeGreaterThan(-1);
    expect(four).toBeGreaterThan(-1);
    // each tag sits inside its own part, before the next part starts
    expect(three).toBeGreaterThan(html.indexOf('class="part"'));
    expect(three).toBeLessThan(two);
    expect(four).toBeGreaterThan(two);
    expect(html).not.toContain("(3+4 points)");
  });

  it("part_points none prints no part points", () => {
    const html = examHtml(exam, { ...LETTER_LAYOUT, part_points: "none" }, {});
    expect(html).not.toContain("[3 points]");
    expect(html).not.toContain("(3+4 points)");
  });

  it("general instructions appear under the header", () => {
    const withText = sectionedExam([3], { general_instructions: "GENERAL-INSTRUCTIONS-MARKER: no calculators; show your work." });
    for (const opts of [{}, { pages: [[0, 1, 2, 3]], qr: [""] }]) {
      const html = examHtml(withText, LETTER_LAYOUT, opts);
      const at = html.indexOf("GENERAL-INSTRUCTIONS-MARKER");
      expect(at).toBeGreaterThan(html.indexOf("<h1>"));
      expect(at).toBeLessThan(html.indexOf('data-block="0"'));
    }
    expect(examHtml(exam, LETTER_LAYOUT, {})).not.toContain("GENERAL-INSTRUCTIONS-MARKER");
  });

  it("per-section numbering restarts at 1 in the second section", () => {
    const two = sectionedExam([2, 2], { parts: false });
    const labels = (layout: typeof LETTER_LAYOUT) => [...examHtml(two, layout, {}).matchAll(/class="q-num">([^<]*)</g)].map((m) => m[1]);
    expect(labels({ ...LETTER_LAYOUT, numbering: "per_section" })).toEqual(["1.", "2.", "1.", "2."]);
    expect(labels(LETTER_LAYOUT)).toEqual(["1.", "2.", "3.", "4."]);
  });

  it("a two-part box question renders one answer area with both part labels", () => {
    const html = examHtml(exam, LETTER_LAYOUT, {});
    const start = html.indexOf('data-q="3"');
    const block = html.slice(start);
    expect(block.match(/class="answer-area/g)).toHaveLength(1);
    const area = block.indexOf('class="answer-area');
    const one = block.indexOf('data-part="(i)"');
    const two = block.indexOf('data-part="(ii)"');
    expect(one).toBeGreaterThan(area);
    expect(two).toBeGreaterThan(one);
    expect(block.match(/data-part="\(i\)"/g)).toHaveLength(1);
    expect(block.match(/data-part="\(ii\)"/g)).toHaveLength(1);
    // the part prompts sit above the answer area, not inside it
    expect(block.indexOf("PART-II-PROMPT-3")).toBeLessThan(area);
    // the row's own label text is printed inside the area
    expect(block.slice(area)).toContain("(i)");
    expect(block.slice(area)).toContain("(ii)");
  });
});

describe("unruled (blank) answer space", () => {
  const blankExam = (lines: number, partLabels: string[] = []): Exam => {
    const base = mcExam(2);
    return {
      ...base,
      questions: base.questions.map((q, i) =>
        i === 0
          ? {
              ...q,
              type: "short_answer" as const,
              options: null,
              parts: partLabels.length ? partLabels.map((label) => ({ label, prompt_md: `Prompt ${label}`, points: 1 })) : null,
              answer_space: { kind: "blank" as const, lines },
            }
          : q,
      ),
    };
  };
  const areaOf = (html: string) => html.slice(html.indexOf('class="answer-area blank"'));

  it("a fill-in blank (0 lines) keeps its write-on line", () => {
    for (const lines of [0, 1]) {
      const html = examHtml(blankExam(lines), LETTER_LAYOUT, {});
      // exactly the markup and CSS the renderer produced before unruled space existed (d4d36c2)
      expect(areaOf(html)).toMatch(/^class="answer-area blank" data-q="1" data-part=""><\/div>/);
      expect(html).toContain(".answer-area.blank { margin-top: 6px; height: 36px; width: 60%; border-bottom: 1px solid #333; }");
    }
    const parts = areaOf(examHtml(blankExam(0, ["(a)", "(b)"]), LETTER_LAYOUT, {})).split('data-q="2"')[0]!;
    expect(parts.match(/class="part-row"/g)).toHaveLength(2);
    expect(parts.match(/width:60%;border-bottom:1px solid #333/g)).toHaveLength(2);
  });

  it("a blank answer space of 8 lines is 8 line-heights tall", () => {
    const html = examHtml(blankExam(8), LETTER_LAYOUT, {});
    expect(areaOf(html)).toMatch(/^class="answer-area blank" data-q="1" data-part="" style="height:224px;width:auto;border-bottom:none"/);
    expect(areaOf(html).slice(0, 400)).not.toContain("rule-line");
  });

  it("a blank answer space with three parts gets three unruled labelled rows", () => {
    const html = examHtml(blankExam(9, ["(a)", "(b)", "(c)"]), LETTER_LAYOUT, {});
    const area = areaOf(html).split('data-q="2"')[0]!;
    expect(area.match(/class="part-row"/g)).toHaveLength(3);
    for (const l of ["(a)", "(b)", "(c)"]) expect(area).toContain(`data-part="${l}" style="height:84px;border-top:none"><span class="part-label">${l}</span>`);
    expect(area).not.toContain("rule-line");
    expect(area.match(/class="answer-area/g)).toHaveLength(1);
  });
});

describe("section instructions that repeat the general instructions", () => {
  it("prints a section's instructions once when they only repeat the general instructions", () => {
    const base = mcExam(3);
    const sentence = "Choose the single best answer for each question.";
    const exam = { ...base, general_instructions: sentence, sections: base.sections.map((s) => ({ ...s, instructions: ` ${sentence} ` })) };
    const html = examHtml(exam, LETTER_LAYOUT, {});
    expect(html.split(sentence).length - 1).toBe(1);
  });
  it("keeps section instructions that differ from the general instructions", () => {
    const base = mcExam(3);
    const exam = { ...base, general_instructions: "No calculators.", sections: base.sections.map((s) => ({ ...s, instructions: "Circle one letter." })) };
    const html = examHtml(exam, LETTER_LAYOUT, {});
    expect(html).toContain("No calculators.");
    expect(html).toContain("Circle one letter.");
  });
});
