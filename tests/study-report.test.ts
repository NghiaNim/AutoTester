import { describe, expect, it } from "vitest";
import { GradeReportSchema, MaterialSetSchema, ReadingSetSchema, RenderedExamSchema } from "@/lib/schemas";
import type { AnswerKey, GradeReport, MaterialSet, ReadingSet, RenderedExam } from "@/lib/schemas";
import { LOW_CONFIDENCE, reportHtml } from "@/lib/study/report";

const OPTIONS = ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Choice ${label}` }));
const box = { part: null, x: 72, y: 100, width: 400, height: 80 };
const mcBase = { type: "multiple_choice", options: OPTIONS, matching: null, parts: null, answer_space: { kind: "mark_option", lines: 0 }, source_chunk_ids: [] };

/** 4 questions on 3 pages: page 1 holds questions 1-2, page 2 holds question 3, page 3 holds question 4. */
const exam: RenderedExam = RenderedExamSchema.parse({
  schema_version: 1,
  id: "ex-report1",
  title: "Intro course mock exam 1",
  version: 1,
  general_knowledge: false,
  time_limit_minutes: 30,
  general_instructions: "",
  total_points: 11,
  sections: [
    { id: "s1", title: "Concepts", instructions: "Answer all." },
    { id: "s2", title: "Applications", instructions: "Answer all." },
  ],
  questions: [
    { ...mcBase, number: 1, section_id: "s1", prompt_md: "PROMPTONE which choice is right", points: 2, topic_id: "t1", source_chunk_ids: ["c1"] },
    { ...mcBase, number: 2, section_id: "s1", prompt_md: "PROMPTTWO which choice is right", points: 2, topic_id: "t3", source_chunk_ids: ["c2"] },
    { number: 3, section_id: "s2", type: "short_answer", prompt_md: "PROMPTTHREE explain the method", options: null, matching: null, parts: null, points: 4, answer_space: { kind: "lines", lines: 6 }, topic_id: "t3", source_chunk_ids: ["c3"] },
    { ...mcBase, number: 4, section_id: "s2", prompt_md: "PROMPTFOUR which choice is right", points: 3, topic_id: "t1", source_chunk_ids: ["c3", "c4"] },
  ],
  layout_manifest: {
    paper_size: "letter",
    unit: "pt",
    page_count: 3,
    pages: [
      { page: 1, qr_payload: "MTS1:ex-report1:1/3", questions: [1, 2].map((number) => ({ number, answer_boxes: [box] })) },
      { page: 2, qr_payload: "MTS1:ex-report1:2/3", questions: [{ number: 3, answer_boxes: [box] }] },
      { page: 3, qr_payload: "MTS1:ex-report1:3/3", questions: [{ number: 4, answer_boxes: [box] }] },
    ],
  },
});

const key: AnswerKey = {
  schema_version: 1,
  exam_id: exam.id,
  entries: exam.questions.map((q) => ({
    number: q.number,
    answer: q.options ? { kind: "option", label: "B" } : { kind: "open" },
    reference_solution_md: `SOLUTION${q.number} the reference reasoning`,
    rubric: q.options ? null : { kind: "steps", steps: [{ description: "State the method", points: 4, part: null }] },
    common_mistakes: [],
  })),
};

/** Chunks: c1 week1 p.3, c2 week1 p.1, c3 week2 p.2, c4 week1 p.5. Topics: t1 and t2 in unit Foundations, t3 in unit Methods. */
const materials: MaterialSet = MaterialSetSchema.parse({
  schema_version: 1,
  id: "mat-1",
  chunks: [
    { id: "c1", text: "chunk one", source: { kind: "file", file: "week1-slides.pdf", page: 3, slide: null } },
    { id: "c2", text: "chunk two", source: { kind: "file", file: "week1-slides.pdf", page: 1, slide: null } },
    { id: "c3", text: "chunk three", source: { kind: "file", file: "week2-slides.pdf", page: 2, slide: null } },
    { id: "c4", text: "chunk four", source: { kind: "file", file: "week1-slides.pdf", page: 5, slide: null } },
  ],
  topics: [
    { id: "t1", name: "Alpha basics", weight: 1, chunk_ids: ["c1"], excluded: false, unit: "Foundations" },
    { id: "t2", name: "Alpha limits", weight: 1, chunk_ids: ["c2"], excluded: false, unit: "Foundations" },
    { id: "t3", name: "Beta basics", weight: 1, chunk_ids: ["c3", "c4"], excluded: false, unit: "Methods" },
  ],
  topic_list_only: false,
});

const answered = (number: number, page: number, option: string | null, text: string | null, confidence: number) => ({ number, state: "answered" as const, transcription: text, selected_option: option, confidence, page });
const cleanPages = { expected_pages: 3, missing: [], duplicate: [], foreign: [] };

function readingsOf(overrides: Partial<ReadingSet> = {}): ReadingSet {
  return ReadingSetSchema.parse({
    schema_version: 1,
    exam_id: exam.id,
    page_report: cleanPages,
    readings: [
      answered(1, 1, "B", null, 0.95),
      answered(2, 1, "C", null, 0.6),
      answered(3, 2, null, "ZEBRATEXT my handwritten answer", 0.45),
      { number: 4, state: "blank", transcription: null, selected_option: null, confidence: 0.9, page: 3 },
    ],
    ...overrides,
  });
}

const grade = (number: number, type: GradeReport["questions"][number]["type"], topic_id: string, points: number, max_points: number, feedback: string) => ({
  number,
  type,
  topic_id,
  points,
  max_points,
  graded_by: type === "short_answer" ? ("model" as const) : ("code" as const),
  criteria: [],
  feedback,
  correct_solution_md: `SOLUTION${number} the reference reasoning`,
  confidence: 0.9,
});

function reportOf(over: Partial<{ q4: ReturnType<typeof grade> }> = {}): GradeReport {
  const questions = [
    grade(1, "multiple_choice", "t1", 2, 2, "FEEDBACK1 correct"),
    grade(2, "multiple_choice", "t3", 0, 2, "FEEDBACK2 wrong option"),
    grade(3, "short_answer", "t3", 1, 4, "FEEDBACK3 half the method is absent"),
    over.q4 ?? grade(4, "multiple_choice", "t1", 0, 3, "FEEDBACK4 no answer"),
  ];
  const sum = (key: "points" | "max_points") => questions.reduce((t, q) => t + q[key], 0);
  const rows = (keyOf: (q: (typeof questions)[number]) => string) =>
    [...new Set(questions.map(keyOf))].map((k) => {
      const qs = questions.filter((q) => keyOf(q) === k);
      return { key: k, points: qs.reduce((t, q) => t + q.points, 0), max_points: qs.reduce((t, q) => t + q.max_points, 0) };
    });
  return GradeReportSchema.parse({
    schema_version: 1,
    exam_id: exam.id,
    attempt_id: "att-1",
    questions,
    total_points: sum("points"),
    max_points: sum("max_points"),
    by_topic: rows((q) => q.topic_id),
    by_type: rows((q) => q.type),
    time_used_minutes: null,
    minutes_late: 0,
  });
}

const html = (readings = readingsOf(), report = reportOf()) => reportHtml({ exam, key, readings, report, materials });
/** The page as plain text, one line per block, so a test can read what a student would. */
const lines = (page: string) =>
  page
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(tr|li|div|p|h\d|section|table|ul|ol)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
const frac = (earned: number, max: number) => new RegExp(`\\b${earned}\\s*(?:/|of|out of)\\s*${max}\\b`);

describe("reportHtml", () => {
  it("the report shows the total, each question's points, the reading, feedback and correct solution", () => {
    const text = lines(html()).join("\n");
    expect(LOW_CONFIDENCE).toBe(0.6);
    expect(text).toMatch(frac(3, 11));
    expect(lines(html()).some((l) => /question 3/i.test(l) && frac(1, 4).test(l))).toBe(true);
    expect(lines(html()).some((l) => /question 2/i.test(l) && frac(0, 2).test(l))).toBe(true);
    expect(text).toContain("ZEBRATEXT my handwritten answer");
    for (const n of [1, 2, 3, 4]) expect(text).toContain(`FEEDBACK${n}`);
    for (const n of [1, 2, 3, 4]) expect(text).toContain(`SOLUTION${n} the reference reasoning`);
    expect(text).toContain("PROMPTTHREE explain the method");
  });

  it("a reading below 0.6 confidence is flagged `check this reading`", () => {
    // Question 3 reads at 0.45 and is flagged; question 2 reads at exactly 0.6 and is not.
    const flagged = lines(html()).filter((l) => /check this reading/i.test(l));
    expect(html().match(/check this reading/gi)).toHaveLength(1);
    expect(flagged).toHaveLength(1);
    const asked = lines(html());
    const at = asked.findIndex((l) => /check this reading/i.test(l));
    const q3 = asked.findIndex((l) => /question 3/i.test(l));
    const q4 = asked.findIndex((l) => /question 4/i.test(l));
    expect(at).toBeGreaterThanOrEqual(q3);
    expect(at).toBeLessThan(q4);
  });

  it("an unreadable reading on a handed-in page is flagged `check this reading` whatever its confidence", () => {
    const readings = readingsOf({
      readings: [
        answered(1, 1, "B", null, 0.95),
        answered(2, 1, "C", null, 0.9),
        answered(3, 2, null, "ZEBRATEXT my handwritten answer", 0.9),
        { number: 4, state: "unreadable", transcription: null, selected_option: null, confidence: 0.95, page: 3 },
      ],
    });
    const asked = lines(html(readings));
    const flagged = asked.filter((l) => /check this reading/i.test(l));
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toMatch(/question 4/i);
  });

  it("missing pages from the page report are listed at the top", () => {
    const readings = readingsOf({
      page_report: { expected_pages: 3, missing: [3], duplicate: [1], foreign: [{ upload_index: 4, reason: "no readable page code" }] },
      readings: [
        answered(1, 1, "B", null, 0.95),
        answered(2, 1, "C", null, 0.9),
        answered(3, 2, null, "ZEBRATEXT my handwritten answer", 0.9),
        { number: 4, state: "unreadable", transcription: null, selected_option: null, confidence: 0, page: null },
      ],
    });
    const page = html(readings, reportOf({ q4: grade(4, "multiple_choice", "t1", 0, 3, "No answer was read.") }));
    const all = lines(page);
    const firstQuestion = all.findIndex((l) => l.includes("PROMPTONE"));
    const top = all.slice(0, firstQuestion).join("\n");
    expect(top).toMatch(/missing/i);
    expect(top).toMatch(/page 3/i);
    expect(top).toMatch(/question\D*\b4\b/i);
    expect(top).toMatch(/duplicate/i);
    expect(top).toMatch(/page 1/i);
    expect(top).toContain("no readable page code");
    // A clean upload prints none of this.
    expect(lines(html()).join("\n")).not.toMatch(/missing/i);
  });

  it("the review list holds the sources of questions that lost points, deduplicated, in file and page order", () => {
    const page = html();
    const heading = /<h\d[^>]*>[^<]*review[^<]*<\/h\d>/i.exec(page);
    expect(heading).not.toBeNull();
    const rest = page.slice(heading!.index + heading![0].length);
    const next = rest.search(/<h[12][\s>]/i);
    const review = lines(next === -1 ? rest : rest.slice(0, next)).join("\n");
    const week1p1 = review.indexOf("week1-slides.pdf, p. 1");
    const week1p5 = review.indexOf("week1-slides.pdf, p. 5");
    const week2p2 = review.indexOf("week2-slides.pdf, p. 2");
    expect(week1p1).toBeGreaterThanOrEqual(0);
    expect(week1p5).toBeGreaterThan(week1p1);
    expect(week2p2).toBeGreaterThan(week1p5);
    // Questions 3 and 4 both cite week 2 page 2; it is listed once. Question 1 lost nothing, so week 1 page 3 is absent.
    expect(review.split("week2-slides.pdf, p. 2")).toHaveLength(2);
    expect(review).not.toContain("week1-slides.pdf, p. 3");
  });

  it("results are broken down by section title, unit and question type", () => {
    const all = lines(html());
    const row = (label: RegExp, earned: number, max: number) => all.some((l) => label.test(l) && frac(earned, max).test(l));
    expect(row(/\bConcepts\b/, 2, 4)).toBe(true);
    expect(row(/\bApplications\b/, 1, 7)).toBe(true);
    expect(row(/\bFoundations\b/, 2, 5)).toBe(true);
    expect(row(/\bMethods\b/, 1, 6)).toBe(true);
    expect(row(/multiple[ _]choice/i, 2, 7)).toBe(true);
    expect(row(/short[ _]answer/i, 1, 4)).toBe(true);
  });

  it("a duplicate page's notice names the questions it held", () => {
    const readings = readingsOf({ page_report: { expected_pages: 3, missing: [], duplicate: [1], foreign: [] } });
    const all = lines(html(readings));
    const notice = all.find((l) => /duplicate/i.test(l))!;
    expect(notice).toMatch(/page 1/i);
    expect(notice).toMatch(/question 1/i);
    expect(notice).toMatch(/question 2/i);
  });

  it("report.html contains no file: reference and carries its own math fonts", () => {
    const page = html();
    expect(page).not.toMatch(/file:/i);
    expect(page).not.toMatch(/<link\b/i);
    expect(page).toContain("data:font/woff2;base64,");
  });

  it("the review list comes from the mock's own sources, even after the materials' ids changed", () => {
    // The mock cites c1..c4 as recorded in sources.json; the current materials were rebuilt and hold other chunks under other ids.
    const rebuilt: MaterialSet = MaterialSetSchema.parse({ ...materials, chunks: [{ id: "n1", text: "new", source: { kind: "file", file: "other.pdf", page: 9, slide: null } }], topics: [{ id: "t9", name: "New", weight: 1, chunk_ids: ["n1"], excluded: false, unit: "Rebuilt" }] });
    const page = reportHtml({ exam, key, readings: readingsOf(), report: reportOf(), materials: rebuilt, sources: materials.chunks });
    expect(page).toContain("week1-slides.pdf, p. 1");
    expect(page).toContain("week2-slides.pdf, p. 2");
    expect(page).not.toContain("other.pdf");
    // The unit table uses the current units and says so.
    expect(page).toMatch(/By unit \(current units\)/);
  });

  it("shows each question's part prompts under its stem and the part beside each criterion", () => {
    const parts = [{ label: "(a)", prompt_md: "PARTAPROMPT define it", points: 2 }, { label: "(b)", prompt_md: "PARTBPROMPT apply it", points: 2 }];
    const parted = RenderedExamSchema.parse({ ...exam, questions: exam.questions.map((q) => (q.number === 3 ? { ...q, parts } : q)) });
    const step = (description: string, part: string) => ({ description, points: 2, part });
    const partKey: AnswerKey = { ...key, entries: key.entries.map((e) => (e.number === 3 ? { ...e, rubric: { kind: "steps" as const, steps: [step("Defines it", "(a)"), step("Applies it", "(b)")] } } : e)) };
    const base = reportOf();
    const q3 = { ...base.questions[2]!, criteria: [
      { criterion_name: "Defines it", level: null, points_earned: 1, points_possible: 2, reasoning: "partly" },
      { criterion_name: "Applies it", level: null, points_earned: 0, points_possible: 2, reasoning: "absent" },
    ] };
    const report = GradeReportSchema.parse({ ...base, questions: [base.questions[0], base.questions[1], q3, base.questions[3]] });
    const page = reportHtml({ exam: parted, key: partKey, readings: readingsOf(), report, materials });
    const all = lines(page);
    expect(all.some((l) => /\(a\)/.test(l) && l.includes("PARTAPROMPT define it"))).toBe(true);
    expect(all.some((l) => /\(b\)/.test(l) && l.includes("PARTBPROMPT apply it"))).toBe(true);
    expect(all.some((l) => /\(a\)/.test(l) && l.includes("Defines it"))).toBe(true);
    expect(all.some((l) => /\(b\)/.test(l) && l.includes("Applies it"))).toBe(true);
  });
});
