import { describe, expect, it } from "vitest";
import { QUIZ_SIZES, quizStyle } from "@/lib/learn/quiz-style";
import { answersToReadings, gradeQuiz, planQuiz, quizView, resultView, writeQuiz } from "@/lib/learn/quiz";
import { narrowMaterials } from "@/lib/learn/select";
import { AnswerKeySchema, BlueprintSchema, ExamSchema, GradeReportSchema, ReadingSetSchema, StyleProfileSchema } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { SENTINEL_ACCEPTED, SENTINEL_MISTAKE, SENTINEL_REFSOL, SENTINEL_RUBRIC, VIEW_EXAM, VIEW_KEY, VIEW_SET, quizLlm, richSet } from "./helpers/learn";

const PATTERN = ["multiple_choice", "multiple_choice", "true_false", "multiple_choice", "short_answer"];

describe("quizStyle", () => {
  it("offers quizzes of 5, 10 and 15 questions", () => {
    expect([...QUIZ_SIZES]).toEqual([5, 10, 15]);
  });

  it.each([5, 10, 15])("describes a valid %i-question quiz in one format section, cycling MC, MC, TF, MC, SA", (size) => {
    const style = quizStyle(size);
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
    expect(style.sections).toHaveLength(1);
    expect(style.sections[0]!.basis).toBe("format");
    const slots = style.sections[0]!.questions;
    expect(slots).toHaveLength(size);
    expect(slots.map((s) => s.type)).toEqual(Array.from({ length: size }, (_, i) => PATTERN[i % 5]));
    expect(slots.map((s) => s.points)).toEqual(slots.map((s) => (s.type === "short_answer" ? 2 : 1)));
    expect(slots.every((s) => s.parts === null)).toBe(true);
  });

  it("labels multiple-choice options A to D and true/false options True and False", () => {
    const style = quizStyle(5);
    const of = (type: string) => style.question_types.find((t) => t.question_type === type);
    expect(of("multiple_choice")?.options?.labels).toEqual(["A", "B", "C", "D"]);
    expect(of("true_false")?.options?.labels).toEqual(["True", "False"]);
    expect(of("short_answer")).toBeDefined();
  });
});

describe("planQuiz", () => {
  const set = richSet(12);
  const chosen = ["c1", "c2", "c5", "c6", "c9", "c10"];

  it("plans only from the chosen slides", () => {
    const result = planQuiz(set, chosen, { size: 5, version: 1 });
    expect(result.error).toBeNull();
    const { style, materials, blueprint } = result.data!;
    BlueprintSchema.parse(blueprint);
    expect(style).toEqual(quizStyle(5));
    expect(materials).toEqual(narrowMaterials(set, chosen).data);
    expect(blueprint.slots).toHaveLength(5);
    expect(blueprint.slots.map((s) => s.type)).toEqual(PATTERN);
    for (const slot of blueprint.slots) {
      expect(slot.chunk_ids.length).toBeGreaterThan(0);
      expect(slot.chunk_ids.every((id) => chosen.includes(id))).toBe(true);
    }
    expect(blueprint.version).toBe(1);
  });

  it("refuses a size other than 5, 10 or 15", () => {
    expect(planQuiz(set, chosen, { size: 7, version: 1 })).toMatchObject({ data: null, status: 400 });
    expect(planQuiz(set, chosen, { size: 0, version: 1 })).toMatchObject({ data: null, status: 400 });
  });

  it("passes on selection errors", () => {
    expect(planQuiz(set, [], { size: 5, version: 1 })).toMatchObject({ status: 400 });
    expect(planQuiz(set, ["c1", "zzz"], { size: 5, version: 1 })).toMatchObject({ status: 400 });
  });

  it("passes on the too-thin error for too few slides", () => {
    const result = planQuiz(set, ["c1"], { size: 5, version: 1 });
    expect(result).toMatchObject({ data: null, status: 422 });
    expect(result.error).toMatch(/too little text/);
    // The fix it offers is one the learner can take: more slides, or a smaller quiz size that is offered.
    expect(result.error).toMatch(/choose more slides/);
    expect(result.error).not.toMatch(/at most \d+ questions/);
  });

  it("is repeatable for the same slides in any order, and a new version differs", () => {
    const a = planQuiz(set, chosen, { size: 5, version: 1 }).data!;
    const b = planQuiz(set, [...chosen].reverse(), { size: 5, version: 1 }).data!;
    const v2 = planQuiz(set, chosen, { size: 5, version: 2 }).data!;
    expect(b.blueprint).toEqual(a.blueprint);
    expect(v2.blueprint.id).not.toBe(a.blueprint.id);
    expect(v2.blueprint.version).toBe(2);
  });
});

describe("writeQuiz", () => {
  it("writes and verifies a quiz in the quiz style from the chosen slides", async () => {
    const { llm } = quizLlm();
    const planned = planQuiz(richSet(12), ["c1", "c2", "c5", "c6", "c9", "c10"], { size: 5, version: 1 }).data!;
    const result = await writeQuiz(planned, [], fakeDeps(llm));
    expect(result.error).toBeNull();
    const { exam, key } = result.data!;
    ExamSchema.parse(exam);
    AnswerKeySchema.parse(key);
    expect(exam.questions.map((q) => q.type)).toEqual(PATTERN);
    expect(exam.total_points).toBe(6);
    expect(exam.questions[2]!.options!.map((o) => o.label)).toEqual(["True", "False"]);
    expect(llm.requests.filter((r) => r.schema_name === "solved_question")).toHaveLength(4);
  });
});

describe("quizView", () => {
  const view = quizView(VIEW_EXAM, VIEW_SET);

  it("shows each question's number, type, points, rendered prompt, options and source slides", () => {
    expect(view).toMatchObject({ id: VIEW_EXAM.id, title: VIEW_EXAM.title, general_knowledge: false, total_points: 7 });
    expect(view.questions.map((q) => [q.number, q.type, q.points])).toEqual([
      [1, "multiple_choice", 1],
      [2, "true_false", 1],
      [3, "short_answer", 2],
      [4, "fill_in", 1],
      [5, "numeric", 1],
      [6, "multiple_choice", 1],
    ]);
    const [q1, q2, q3] = view.questions;
    expect(q1!.prompt_html).toContain("mixes");
    expect(q1!.prompt_html).not.toContain("**");
    expect(q1!.options!.map((o) => o.label)).toEqual(["A", "B", "C", "D"]);
    expect(q1!.options![1]!.text_html).toContain("Attention");
    expect(q2!.options!.map((o) => o.label)).toEqual(["True", "False"]);
    expect(q3!.options).toBeNull();
    expect(q3!.parts).toBeNull();
    // An id the set does not have is left out.
    expect(q1!.sources.map((s) => s.chunk_id)).toEqual(["c1"]);
    expect(q1!.sources[0]).toMatchObject({ file: "deck.pptx", slide: 1, label: "slide 1", title: "Scaled dot-product attention" });
    expect(q3!.sources.map((s) => s.label)).toEqual(["slide 1", "p. 12"]);
  });

  it("carries nothing from the answer key", () => {
    const json = JSON.stringify(view);
    for (const sentinel of [SENTINEL_REFSOL, SENTINEL_MISTAKE, SENTINEL_RUBRIC, SENTINEL_ACCEPTED]) expect(json).not.toContain(sentinel);
  });
});

const ANSWERS = {
  "1": "B",
  "2": "False",
  "3": "  Scores are scaled to keep the variance near one.  ",
  "4": " sentinelaccepted ",
  "5": "8",
};

describe("answersToReadings", () => {
  it("turns typed answers into one confident reading per question", () => {
    const result = answersToReadings(VIEW_EXAM, { ...ANSWERS, "6": "   " });
    expect(result.error).toBeNull();
    const set = ReadingSetSchema.parse(result.data);
    expect(set.exam_id).toBe(VIEW_EXAM.id);
    expect(set.page_report).toEqual({ expected_pages: 1, missing: [], duplicate: [], foreign: [] });
    expect(set.readings).toEqual([
      { number: 1, state: "answered", transcription: null, selected_option: "B", confidence: 1, page: null },
      { number: 2, state: "answered", transcription: null, selected_option: "False", confidence: 1, page: null },
      { number: 3, state: "answered", transcription: "Scores are scaled to keep the variance near one.", selected_option: null, confidence: 1, page: null },
      { number: 4, state: "answered", transcription: "sentinelaccepted", selected_option: null, confidence: 1, page: null },
      { number: 5, state: "answered", transcription: "8", selected_option: null, confidence: 1, page: null },
      { number: 6, state: "blank", transcription: null, selected_option: null, confidence: 1, page: null },
    ]);
  });

  it("reads a missing or empty answer as blank", () => {
    const set = answersToReadings(VIEW_EXAM, { "1": "", "3": "" }).data!;
    expect(set.readings.map((r) => r.state)).toEqual(["blank", "blank", "blank", "blank", "blank", "blank"]);
    expect(set.readings.every((r) => r.transcription === null && r.selected_option === null)).toBe(true);
  });

  it("refuses a choice answer that is not one of the question's labels", () => {
    expect(answersToReadings(VIEW_EXAM, { "1": "E" })).toMatchObject({ data: null, status: 400 });
    expect(answersToReadings(VIEW_EXAM, { "2": "Maybe" })).toMatchObject({ data: null, status: 400 });
    expect(answersToReadings(VIEW_EXAM, { "2": "B" })).toMatchObject({ data: null, status: 400 });
  });
});

/** The open-question grader gives half the rubric. */
const halfGrader = () =>
  fakeLlm({ open_grade: { criteria: [{ criterion_name: `${SENTINEL_RUBRIC}-variance`, level: null, points_earned: 1, reasoning: "Mentions variance only." }], feedback: "Say why it matters.", confidence: 0.9 } });

describe("gradeQuiz", () => {
  it("grades choice and objective answers in code and open ones by the grader, totals in code", async () => {
    const llm = halfGrader();
    const result = await gradeQuiz(VIEW_EXAM, VIEW_KEY, ANSWERS, fakeDeps(llm), "att-1");
    expect(result.error).toBeNull();
    const report = GradeReportSchema.parse(result.data);
    expect(report.attempt_id).toBe("att-1");
    expect(report.exam_id).toBe(VIEW_EXAM.id);
    expect(report.questions.map((q) => q.points)).toEqual([1, 0, 1, 1, 1, 0]);
    expect(report.questions.map((q) => q.graded_by)).toEqual(["code", "code", "model", "code", "code", "code"]);
    expect(report.total_points).toBe(4);
    expect(report.max_points).toBe(7);

    const grades = llm.requests.filter((r) => r.schema_name === "open_grade");
    expect(grades).toHaveLength(1);
    expect(llm.textOf(grades[0]!)).toContain("Scores are scaled to keep the variance near one.");
    expect(grades[0]!.user.some((p) => p.type === "image")).toBe(false);
  });

  it("gives nothing for blank answers without calling the grader", async () => {
    const llm = fakeLlm({});
    const result = await gradeQuiz(VIEW_EXAM, VIEW_KEY, {}, fakeDeps(llm), "att-blank");
    expect(result.error).toBeNull();
    expect(result.data!.total_points).toBe(0);
    expect(llm.requests).toHaveLength(0);
  });

  it("refuses an invalid choice label", async () => {
    const result = await gradeQuiz(VIEW_EXAM, VIEW_KEY, { "1": "Z" }, fakeDeps(fakeLlm({})), "att-bad");
    expect(result).toMatchObject({ data: null, status: 400 });
  });
});

describe("resultView", () => {
  it("shows the learner's answers, scores, feedback, the correct answers and solutions after grading", async () => {
    const report = (await gradeQuiz(VIEW_EXAM, VIEW_KEY, ANSWERS, fakeDeps(halfGrader()), "att-r")).data!;
    const view = resultView(VIEW_EXAM, VIEW_KEY, ANSWERS, report, VIEW_SET);
    expect(view.total_points).toBe(4);
    expect(view.max_points).toBe(7);
    const [q1, q2, q3, q4, q5, q6] = view.questions;

    expect(q1).toMatchObject({ number: 1, type: "multiple_choice", points: 1, max_points: 1, correct: true, correct_answer: "B. Attention" });
    expect(q1!.your_answer).not.toBeNull();
    expect(q1!.sources.map((s) => s.chunk_id)).toEqual(["c1"]);
    expect(q1!.solution_html).toContain(`${SENTINEL_REFSOL}-1`);

    // An option whose text is its label (true/false) is shown once, and choice feedback speaks to the learner.
    expect(q2).toMatchObject({ points: 0, correct: false, correct_answer: "True" });
    expect(q2!.feedback).toMatch(/^You chose /);
    expect(q2!.feedback).not.toMatch(/read/);

    expect(q3).toMatchObject({ points: 1, max_points: 2, correct: false, correct_answer: null, feedback: "Say why it matters." });
    expect(q3!.your_answer).toContain("Scores are scaled to keep the variance near one.");
    expect(q3!.criteria).toEqual([{ name: `${SENTINEL_RUBRIC}-variance`, points_earned: 1, points_possible: 2, reasoning: "Mentions variance only." }]);

    expect(q4).toMatchObject({ correct: true, correct_answer: SENTINEL_ACCEPTED });
    expect(q5).toMatchObject({ correct: true, correct_answer: "8" });

    expect(q6).toMatchObject({ points: 0, correct: false, your_answer: null, correct_answer: "C. Softmax" });
    expect(q6!.feedback.length).toBeGreaterThan(0);
  });
});
