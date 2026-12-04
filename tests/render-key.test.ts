import { describe, expect, it } from "vitest";
import { renderAnswerKey } from "@/lib/pipeline";
import { chromePath } from "@/lib/render/chrome";
import { examHtml } from "@/lib/render/exam-html";
import { AnswerKeySchema, ExamSchema } from "@/lib/schemas";
import type { AnswerKey, Exam, MaterialSet } from "@/lib/schemas";
import { LETTER_LAYOUT } from "./helpers/sample-exam";

const criterion = (name: string, points: number, mark: string) => ({
  name,
  description: `CRIT-DESC-${mark}`,
  points,
  part: null,
  levels: (["Excellent", "Good", "Developing", "Beginning"] as const).map((level, i) => ({ name: level, description: `LEVEL-${mark}-${level}`, percentage: 100 - i * 30 })),
});

const exam: Exam = ExamSchema.parse({
  schema_version: 1,
  id: "ex-key001",
  title: "Cell biology midterm",
  version: 1,
  general_knowledge: false,
  time_limit_minutes: 50,
  general_instructions: "Answer every question.",
  total_points: 21,
  sections: [
    { id: "s1", title: "Short questions", instructions: "" },
    { id: "s2", title: "Longer questions", instructions: "" },
  ],
  questions: [
    {
      number: 1,
      section_id: "s1",
      type: "multiple_choice",
      prompt_md: "Which organelle makes ATP?",
      options: ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Choice ${label}` })),
      matching: null,
      parts: null,
      points: 1,
      answer_space: { kind: "mark_option", lines: 0 },
      topic_id: "t1",
      source_chunk_ids: ["c1", "c2", "c3", "c4"],
    },
    {
      number: 2,
      section_id: "s1",
      type: "numeric",
      prompt_md: "Compute the rate.",
      options: null,
      matching: null,
      parts: null,
      points: 2,
      answer_space: { kind: "blank", lines: 1 },
      topic_id: "t1",
      source_chunk_ids: [],
    },
    {
      number: 3,
      section_id: "s2",
      type: "worked_problem",
      prompt_md: "Derive the result.",
      options: null,
      matching: null,
      parts: [
        { label: "(i)", prompt_md: "Set up the equation.", points: 3 },
        { label: "(ii)", prompt_md: "Solve it.", points: 4 },
      ],
      points: 7,
      answer_space: { kind: "box", lines: 8 },
      topic_id: "t2",
      source_chunk_ids: ["c5"],
    },
    {
      number: 4,
      section_id: "s2",
      type: "essay",
      prompt_md: "Discuss the role of the membrane.",
      options: null,
      matching: null,
      parts: null,
      points: 10,
      answer_space: { kind: "full_page", lines: 0 },
      topic_id: "t2",
      source_chunk_ids: ["c6"],
    },
    {
      number: 5,
      section_id: "s2",
      type: "fill_in",
      prompt_md: "The powerhouse of the cell is the ____.",
      options: null,
      matching: null,
      parts: null,
      points: 1,
      answer_space: { kind: "blank", lines: 1 },
      topic_id: "t1",
      source_chunk_ids: [],
    },
  ],
});

const key: AnswerKey = AnswerKeySchema.parse({
  schema_version: 1,
  exam_id: exam.id,
  entries: [
    { number: 1, answer: { kind: "option", label: "C" }, reference_solution_md: "REFSOL-ONE mitochondria produce ATP.", rubric: null, common_mistakes: ["MISTAKE-ONE confusing it with the nucleus"] },
    { number: 2, answer: { kind: "numeric", value: 42.5, tolerance: 0.1, unit: "mol/s" }, reference_solution_md: "REFSOL-TWO divide the totals.", rubric: null, common_mistakes: [] },
    {
      number: 3,
      answer: { kind: "open" },
      reference_solution_md: "REFSOL-THREE start from the balance equation.",
      rubric: {
        kind: "steps",
        steps: [
          { description: "STEP-DESC-A write the equation", points: 3, part: "(i)" },
          { description: "STEP-DESC-B solve for x", points: 4, part: "(ii)" },
        ],
      },
      common_mistakes: ["MISTAKE-THREE dropping the sign"],
    },
    {
      number: 4,
      answer: { kind: "open" },
      reference_solution_md: "REFSOL-FOUR a strong essay covers transport.",
      rubric: { kind: "criteria", criteria: [criterion("Content", 6, "X"), criterion("Clarity", 4, "Y")] },
      common_mistakes: ["MISTAKE-FOUR listing without explaining"],
    },
    { number: 5, answer: { kind: "accepted", answers: ["ACCEPTED-MITOCHONDRION", "ACCEPTED-MITOCHONDRIA"], case_sensitive: false }, reference_solution_md: "REFSOL-FIVE it is the mitochondrion.", rubric: null, common_mistakes: [] },
  ],
});

const chunk = (id: string, source: MaterialSet["chunks"][number]["source"]) => ({ id, text: `text of ${id}`, source });
const sources: MaterialSet["chunks"] = [
  chunk("c1", { kind: "file", file: "deck.pdf", page: 3, slide: null }),
  chunk("c2", { kind: "file", file: "lecture.pptx", page: null, slide: 5 }),
  chunk("c3", { kind: "url", url: "https://example.org/reference" }),
  chunk("c4", { kind: "file", file: "deck.pdf", page: 3, slide: null }),
  chunk("c5", { kind: "file", file: "notes.pdf", page: 12, slide: null }),
  chunk("c6", { kind: "topic_list" }),
];

const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
/** `marker` and the number `n` within 80 characters of each other, in either order. */
const near = (haystack: string, marker: string, n: number) => new RegExp(`${marker}[^]{0,80}?(?<![\\d.])${n}(?![\\d.])|(?<![\\d.])${n}(?![\\d.])[^]{0,80}?${marker}`).test(haystack);

describe("keyHtml", () => {
  it("the key HTML shows every question's correct option or reference solution, its rubric points and its sources as `deck.pdf, p. 3`", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const html = keyHtml(exam, key, sources, LETTER_LAYOUT);
    const plain = text(html);

    expect(html).toContain("Cell biology midterm — Answer key");
    // every question's reference solution
    for (const mark of ["REFSOL-ONE", "REFSOL-TWO", "REFSOL-THREE", "REFSOL-FOUR", "REFSOL-FIVE"]) expect(plain).toContain(mark);
    // the correct option, the numeric answer and the accepted answers
    expect(plain).toMatch(/(Answer|Correct)\W*(option\W*)?C\b/i);
    expect(plain).toContain("42.5");
    expect(plain).toContain("ACCEPTED-MITOCHONDRION");
    expect(plain).toContain("ACCEPTED-MITOCHONDRIA");
    // rubric: steps with their points, criteria with their points
    expect(near(plain, "STEP-DESC-A", 3)).toBe(true);
    expect(near(plain, "STEP-DESC-B", 4)).toBe(true);
    expect(plain).toContain("CRIT-DESC-X");
    expect(near(plain, "Content", 6)).toBe(true);
    expect(near(plain, "Clarity", 4)).toBe(true);
    // common mistakes
    for (const mark of ["MISTAKE-ONE", "MISTAKE-THREE", "MISTAKE-FOUR"]) expect(plain).toContain(mark);
    // sources: file and page, file and slide, a url; a source repeated by two chunks is listed once, in first-seen order
    expect(plain).toContain("deck.pdf, p. 3");
    expect(plain.match(/deck\.pdf, p\. 3/g)).toHaveLength(1);
    expect(plain).toContain("lecture.pptx, slide 5");
    expect(plain).toContain("https://example.org/reference");
    expect(plain).toContain("notes.pdf, p. 12");
    const deck = plain.indexOf("deck.pdf, p. 3");
    const slide = plain.indexOf("lecture.pptx, slide 5");
    const url = plain.indexOf("https://example.org/reference");
    expect(deck).toBeLessThan(slide);
    expect(slide).toBeLessThan(url);
  });

  it("builds without sources (null) and prints no source line for a topic-list chunk", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const none = text(keyHtml(exam, key, null, LETTER_LAYOUT));
    expect(none).toContain("REFSOL-ONE");
    expect(none).not.toContain("deck.pdf");
    const plain = text(keyHtml(exam, key, sources, LETTER_LAYOUT));
    expect(plain).not.toContain("topic_list");
  });

  it("the student HTML contains none of the key's reference solutions, rubric descriptions or common mistakes", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    // the markers really are in the key, so their absence from the exam means something
    const keyPage = keyHtml(exam, key, sources, LETTER_LAYOUT);
    const markers = ["REFSOL-", "MISTAKE-", "STEP-DESC-", "CRIT-DESC-", "LEVEL-X-", "ACCEPTED-MITOCHON"];
    for (const marker of markers) expect(keyPage).toContain(marker);

    const blocks = exam.questions.length + exam.sections.length;
    const flat = examHtml(exam, LETTER_LAYOUT, {});
    const paged = examHtml(exam, LETTER_LAYOUT, { pages: [Array.from({ length: blocks }, (_, i) => i)], qr: [""] });
    for (const html of [flat, paged]) {
      for (const marker of markers) expect(html).not.toContain(marker);
      expect(html).not.toContain("Answer key");
    }
  });
});

describe.skipIf(chromePath() === null)("renderAnswerKey in Chrome", () => {
  it(
    "renderAnswerKey returns a PDF",
    async () => {
      const result = await renderAnswerKey(exam, key, sources, LETTER_LAYOUT);
      expect(result.error).toBeNull();
      const { pdf } = result.data!;
      expect(Buffer.from(pdf.slice(0, 4)).toString("latin1")).toBe("%PDF");
      expect(pdf.length).toBeGreaterThan(1000);
    },
    120_000,
  );
});

describe("keyHtml labels and gaps", () => {
  const perSection = { ...LETTER_LAYOUT, numbering: "per_section" as const };

  it("the key labels questions as the printed exam does", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const html = keyHtml(exam, key, sources, perSection);
    const plain = text(html);
    const printed = [...examHtml(exam, perSection, {}).matchAll(/class="q-num">([^<]*)</g)].map((m) => m[1]!);
    expect(printed).toEqual(["1.", "2.", "1.", "2.", "3."]);
    // section 2 starts with its title, then its first question labelled "1."
    const second = plain.indexOf("Longer questions");
    expect(second).toBeGreaterThan(-1);
    expect(plain.slice(second)).toMatch(/^Longer questions\s+1\.\s/);
    expect(plain.indexOf("Short questions")).toBeLessThan(second);
    expect(plain).not.toMatch(/Question \d/);
  });

  it("a question missing from the key is shown as having no key entry", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const partial = { ...key, entries: key.entries.filter((e) => e.number !== 2) };
    const plain = text(keyHtml(exam, partial, sources, LETTER_LAYOUT));
    expect(plain).toMatch(/2\.\s*\(2 points\)\s*No key entry/);
    expect(plain).toContain("REFSOL-ONE");
  });
});

describe("keyHtml shows each question as printed", () => {
  it("prints the stem, both part labels with points, and every option with only the correct one marked", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const html = keyHtml(exam, key, sources, LETTER_LAYOUT);
    const plain = text(html);
    for (const q of exam.questions) expect(plain).toContain(q.prompt_md);
    // the stem comes before the answer
    expect(plain.indexOf("Which organelle makes ATP?")).toBeLessThan(plain.indexOf("REFSOL-ONE"));
    expect(plain).toMatch(/\(i\)\s+Set up the equation\.\s+\[3 points\]/);
    expect(plain).toMatch(/\(ii\)\s+Solve it\.\s+\[4 points\]/);

    const list = /<ul class="key-options">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
    const items = [...list.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]!);
    expect(items).toHaveLength(4);
    ["A", "B", "C", "D"].forEach((label, i) => {
      expect(text(items[i]!)).toContain(`${label}.`);
      expect(text(items[i]!)).toContain(`Choice ${label}`);
    });
    expect(items.filter((item) => item.includes("✓"))).toEqual([items[2]]);
    expect(items[2]).toMatch(/<b>[\s\S]*Choice C[\s\S]*✓[\s\S]*<\/b>/);
    for (const i of [0, 1, 3]) expect(items[i]).not.toContain("<b>");
  });

  it("prints a matching question's two lists, and question text as safe Markdown", async () => {
    const { keyHtml } = await import("@/lib/render/key-html");
    const item = (label: string, text_md: string) => ({ label, text_md });
    const matchingExam = ExamSchema.parse({
      ...exam,
      total_points: 2,
      questions: [
        {
          number: 1,
          section_id: "s1",
          type: "matching",
          prompt_md: "Match each **organelle** <script>alert(1)</script> to its job.",
          options: null,
          matching: { left: [item("1", "LEFT-MITO"), item("2", "LEFT-RIBO")], right: [item("A", "RIGHT-PROTEIN"), item("B", "RIGHT-ATP")] },
          parts: null,
          points: 2,
          answer_space: { kind: "blank", lines: 2 },
          topic_id: "t1",
          source_chunk_ids: [],
        },
      ],
    });
    const matchingKey = AnswerKeySchema.parse({
      schema_version: 1,
      exam_id: matchingExam.id,
      entries: [{ number: 1, answer: { kind: "matching", pairs: [{ left: "1", right: "B" }, { left: "2", right: "A" }] }, reference_solution_md: "REFSOL-MATCH", rubric: null, common_mistakes: [] }],
    });
    const html = keyHtml(matchingExam, matchingKey, null, LETTER_LAYOUT);
    const plain = text(html);
    for (const listed of ["1. LEFT-MITO", "2. LEFT-RIBO", "A. RIGHT-PROTEIN", "B. RIGHT-ATP"]) expect(plain).toContain(listed);
    expect(html).toContain("<strong>organelle</strong>");
    expect(html).not.toContain("<script>");
  });
});
