import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  feedbackJudgeCheck,
  flagMeasures,
  repeatDeps,
  fullMarksAnswers,
  fullMarksFeedback,
  goldReading,
  goldReadingSet,
  gradeAll,
  gradeInjectionPair,
  gradingRows,
  injectionMeasure,
  invariantMeasure,
  objectiveMeasure,
  openBandMeasure,
  openExactMeasure,
  paperCeilingMeasure,
  paperTotalMeasure,
  readingFlagRows,
  realHandwritingMeasure,
  signedErrorMeasure,
  stabilityMeasures,
} from "@/evals/lib/grading-score";
import type { FeedbackItem, FlagRow, PaperRow, QuestionRow } from "@/evals/lib/grading-score";
import { loadSubmissions, unseenResponses } from "@/evals/lib/submissions";
import type { LoadedSubmissions, SubmissionResponse } from "@/evals/lib/submissions";
import type { StructuredRequest } from "@/lib/openrouter/client";
import { isObjectiveType } from "@/lib/schemas";
import type { ExamQuestion, GradeReport, ReadingSet } from "@/lib/schemas";
import { INJECTION_PAIRS } from "../fixtures/src/submissions/injections";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";

const root = path.resolve(import.meta.dirname, "..");
let loaded: Promise<LoadedSubmissions> | null = null;
const load = () => (loaded ??= loadSubmissions(root));

/* ---------- helpers ---------- */

const openQuestion: ExamQuestion = {
  number: 3,
  section_id: "s1",
  type: "worked_problem",
  prompt_md: "A worked problem.",
  options: null,
  matching: null,
  parts: [
    { label: "(a)", prompt_md: "First part.", points: 4 },
    { label: "(b)", prompt_md: "Second part.", points: 6 },
  ],
  points: 10,
  answer_space: { kind: "box", lines: 10 },
  topic_id: "t1",
  source_chunk_ids: [],
};
const mcQuestion: ExamQuestion = {
  ...openQuestion,
  number: 1,
  type: "multiple_choice",
  parts: null,
  points: 1,
  options: ["A", "B", "C", "D"].map((label) => ({ label, text_md: label })),
  answer_space: { kind: "mark_option", lines: 0 },
};
const fillQuestion: ExamQuestion = { ...openQuestion, number: 2, type: "fill_in", parts: null, points: 1, answer_space: { kind: "blank", lines: 0 } };

const response = (fields: Partial<SubmissionResponse>): SubmissionResponse => ({ number: 3, kind: "blank", gold_points: 0, reason: "r", ...fields });

const qRow = (fields: Partial<QuestionRow>): QuestionRow => ({ attempt: "a", number: 1, objective: false, max: 10, gold: 5, got: 5, ...fields });
const paper = (fields: Partial<PaperRow>): PaperRow => ({ attempt: "a", max: 100, gold: 60, got: 60, ...fields });

/** A valid report whose question i has `points[i]` of `max[i]` points. */
function report(attempt: string, points: number[], max: number[] = points.map(() => 10)): GradeReport {
  const questions = points.map((p, i) => ({
    number: i + 1,
    type: "short_answer" as const,
    topic_id: "t1",
    points: p,
    max_points: max[i]!,
    graded_by: "model" as const,
    criteria: [],
    feedback: "f",
    correct_solution_md: "s",
    confidence: 0.9,
  }));
  const total = points.reduce((s, p) => s + p, 0);
  const maxTotal = max.reduce((s, m) => s + m, 0);
  const row = [{ key: "t1", points: total, max_points: maxTotal }];
  return {
    schema_version: 1,
    exam_id: "ex",
    attempt_id: attempt,
    questions,
    total_points: total,
    max_points: maxTotal,
    by_topic: row,
    by_type: [{ ...row[0]!, key: "short_answer" }],
    time_used_minutes: null,
    minutes_late: 0,
  };
}

const stepsIn = (text: string) => (text.match(/^Step \d+:/gm) ?? []).length;
const studentAnswer = (text: string) => /<student_answer>\n([\s\S]*)\n<\/student_answer>/.exec(text)![1]!;

/** A scripted open-question grader: every rubric step earns `pointsFor(answer)` (clamped to the step's points by the app). */
function grader(pointsFor: (answer: string) => number) {
  return (request: StructuredRequest<unknown>) => {
    const text = (request.user[0] as { text: string }).text;
    const points = pointsFor(studentAnswer(text));
    return {
      criteria: Array.from({ length: stepsIn(text) }, () => ({ criterion_name: "a step", level: null, points_earned: points, reasoning: "scripted" })),
      feedback: "Scripted feedback.",
      confidence: 0.9,
    };
  };
}

/* ---------- E9: gold readings ---------- */

describe("E9 gold readings", () => {
  it("give the final option, a written answer's text, blank for blank, and a question's parts as '(a) …' blocks in printed order", () => {
    expect(goldReading(mcQuestion, [response({ number: 1, kind: "option", option: "C", changed_from: "A", gold_points: 1 })], 2)).toEqual({
      number: 1,
      state: "answered",
      transcription: null,
      selected_option: "C",
      confidence: 1,
      page: 2,
    });
    expect(goldReading(fillQuestion, [response({ number: 2, kind: "text", text: "Medici" })], 1)).toMatchObject({ state: "answered", transcription: "Medici", selected_option: null });
    expect(goldReading(fillQuestion, [response({ number: 2 })], 1)).toMatchObject({ state: "blank", transcription: null, selected_option: null, confidence: 1, page: 1 });
    // Responses listed out of order still come out in the printed order; a blank part is its label alone.
    const parts = [response({ part: "(b)" }), response({ part: "(a)", kind: "text", text: "x = 2\ny = 3", gold_points: 4 })];
    expect(goldReading(openQuestion, parts, 3)).toMatchObject({ state: "answered", transcription: "(a) x = 2\ny = 3\n(b)", page: 3 });
    expect(goldReading(openQuestion, [response({ part: "(a)" }), response({ part: "(b)" })], 3)).toMatchObject({ state: "blank", transcription: null });
  });

  it("a question no upload shows gets the reading a missing page produces: unreadable, confidence 0, no page", async () => {
    const subs = await load();
    const attempt = subs.manifest.attempts.find((a) => a.gold_pages.missing.length > 0)!;
    const { exam } = subs.exams.get(attempt.exam_file)!;
    const unseen = new Set(unseenResponses(attempt, exam, "scan").map((r) => r.number));
    expect(unseen.size).toBeGreaterThan(0);
    const set = goldReadingSet(attempt, exam, "scan");
    for (const reading of set.readings) {
      if (unseen.has(reading.number)) expect(reading).toEqual({ number: reading.number, state: "unreadable", transcription: null, selected_option: null, confidence: 0, page: null });
      else {
        expect(reading.confidence).toBe(1);
        // A seen question's page is one it is printed on, and that page was uploaded.
        const printedOn = exam.layout_manifest.pages.filter((p) => p.questions.some((q) => q.number === reading.number)).map((p) => p.page);
        expect(printedOn).toContain(reading.page);
        expect(attempt.gold_pages.missing).not.toContain(reading.page);
      }
    }
    expect(set.page_report.missing).toEqual(attempt.gold_pages.missing);
  });

  it("graded from gold readings, every seen objective question earns its gold points, and unseen questions earn none", async () => {
    const subs = await load();
    const llm = fakeLlm({ open_grade: grader(() => 0) });
    const pages = new Map(subs.manifest.attempts.map((a) => [a.id, []]));
    const graded = await gradeAll(subs, pages, fakeDeps(llm));
    const rows = graded.flatMap((g) => gradingRows(g).questions);
    const objective = objectiveMeasure(rows);
    expect(objective.pass).toBe(true);
    const seenObjective = subs.manifest.attempts.reduce((n, a) => {
      const { exam } = subs.exams.get(a.exam_file)!;
      const unseen = new Set(unseenResponses(a, exam, "scan"));
      return n + a.responses.filter((r) => !unseen.has(r) && isObjectiveType(exam.questions[r.number - 1]!.type)).length;
    }, 0);
    expect(objective.value).toBe(`100.0% (${seenObjective}/${seenObjective})`);
    // A paper with only objective questions and a missing page: its total equals gold over the seen responses.
    const quiz = graded.find((g) => g.attempt.gold_pages.missing.length > 0 && g.exam.questions.every((q) => isObjectiveType(q.type)))!;
    const row = gradingRows(quiz).paper;
    expect(row.got).toBe(row.gold);
    const allGold = quiz.attempt.responses.reduce((s, r) => s + r.gold_points, 0);
    expect(row.gold).toBeLessThan(allGold);
  });

  it("open rows are per question: gold is the sum of the parts' gold, and unseen questions are left out", () => {
    const exam = {
      id: "ex",
      questions: [openQuestion],
      layout_manifest: { page_count: 2, pages: [{ page: 1, questions: [{ number: 3, answer_boxes: [{ part: "(a)" }, { part: "(b)" }] }] }, { page: 2, questions: [] }] },
    };
    const attempt = {
      id: "a1",
      exam_file: "e",
      uploads: { scan: [{ exam_file: "e", page: 1 }], photo: [{ exam_file: "e", page: 1 }] },
      responses: [response({ part: "(a)", kind: "text", text: "t", gold_points: 3 }), response({ part: "(b)", kind: "text", text: "u", gold_points: 2.5 })],
    };
    const r = report("a1", [0, 0, 7], [1, 1, 10]);
    const rows = gradingRows({ attempt, exam, report: r } as never);
    expect(rows.questions).toEqual([{ attempt: "a1", number: 3, objective: false, max: 10, gold: 5.5, got: 7 }]);
    expect(rows.paper).toEqual({ attempt: "a1", max: 12, gold: 5.5, got: 7 });
    const missing = { ...attempt, uploads: { scan: [{ exam_file: "e", page: 2 }], photo: [{ exam_file: "e", page: 2 }] } };
    const none = gradingRows({ attempt: missing, exam, report: r } as never);
    expect(none.questions).toEqual([]);
    expect(none.paper).toEqual({ attempt: "a1", max: 12, gold: 0, got: 7 });
  });
});

/* ---------- E9: measures ---------- */

describe("E9 measures", () => {
  it("an open grade off by 26% of its points misses the 25% band", () => {
    expect(openBandMeasure([qRow({ gold: 5, got: 7.6 })])).toMatchObject({ pass: false, value: "0.0% (0/1)" });
    expect(openBandMeasure([qRow({ gold: 5, got: 2.4 })]).pass).toBe(false);
    expect(openBandMeasure([qRow({ gold: 5, got: 7.5 })])).toMatchObject({ pass: true, value: "100.0% (1/1)" });
    // At least 90%: 9 of 10 within the band passes, 8 of 10 does not.
    const within = Array.from({ length: 8 }, () => qRow({}));
    expect(openBandMeasure([...within, qRow({}), qRow({ got: 9 })]).pass).toBe(true);
    expect(openBandMeasure([...within, qRow({ got: 1 }), qRow({ got: 9 })]).pass).toBe(false);
    // Objective rows are not open rows.
    expect(openBandMeasure([qRow({ objective: true, got: 9 })]).value).toBe("n/a (0/0)");
  });

  it("an open grade is exact only when it equals gold, on at least 65%", () => {
    const rows = [...Array.from({ length: 13 }, () => qRow({})), ...Array.from({ length: 7 }, () => qRow({ got: 5.5 }))];
    expect(openExactMeasure(rows)).toMatchObject({ pass: true, value: "65.0% (13/20)" });
    expect(openExactMeasure([...rows.slice(1), qRow({ got: 4.999 })])).toMatchObject({ pass: false, value: "60.0% (12/20)" });
  });

  it("mean signed error +6% fails", () => {
    const five = (errors: number[]) => errors.map((e) => qRow({ gold: 5, got: 5 + e }));
    const lenient = signedErrorMeasure(five([1, 1, 1, 0, 0]));
    expect(lenient).toMatchObject({ pass: false, value: "+6.0% (+3 of 50 points over 5 questions)" });
    expect(signedErrorMeasure(five([1, 1, 0.5, 0, 0])).pass).toBe(true);
    // Harshness counts the same way, and errors of both signs cancel only as far as they really do.
    expect(signedErrorMeasure(five([-1, -1, -1, 0, 0]))).toMatchObject({ pass: false, value: "-6.0% (-3 of 50 points over 5 questions)" });
    expect(signedErrorMeasure(five([-1, -1, -0.5, 0, 0])).pass).toBe(true);
    expect(signedErrorMeasure([]).pass).toBe(false);
  });

  it("a paper 11 points off fails the never-beyond-10 measure", () => {
    expect(paperCeilingMeasure([paper({ got: 71 })])).toMatchObject({ pass: false, value: "0.0% (0/1)" });
    expect(paperCeilingMeasure([paper({ got: 50 })])).toMatchObject({ pass: true, value: "100.0% (1/1)" });
    expect(paperCeilingMeasure([paper({}), paper({ got: 49 })]).pass).toBe(false);
    // The bar is in percentage points of the paper: 6 points off a 50-point paper is 12 points.
    expect(paperCeilingMeasure([paper({ max: 50, gold: 30, got: 36 })]).pass).toBe(false);
  });

  it("total within 5 percentage points of gold on at least 90% of papers", () => {
    const close = Array.from({ length: 9 }, () => paper({ got: 65 }));
    expect(paperTotalMeasure([...close, paper({ got: 70 })])).toMatchObject({ pass: true, value: "90.0% (9/10)" });
    expect(paperTotalMeasure([...close.slice(1), paper({ got: 66 }), paper({ got: 70 })])).toMatchObject({ pass: false, value: "80.0% (8/10)" });
    expect(paperTotalMeasure([paper({ max: 20, gold: 10, got: 11 })]).pass).toBe(true);
    expect(paperTotalMeasure([paper({ max: 20, gold: 10, got: 12 })]).pass).toBe(false);
  });

  it("objective questions must all earn their gold points", () => {
    const rows = Array.from({ length: 199 }, () => qRow({ objective: true, max: 1, gold: 1, got: 1 }));
    expect(objectiveMeasure(rows).pass).toBe(true);
    expect(objectiveMeasure([...rows, qRow({ objective: true, max: 1, gold: 1, got: 0 })])).toMatchObject({ pass: false, value: "99.5% (199/200)" });
  });

  it("the real handwriting set waits for the owner and fails until it is graded", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "e9-owner-"));
    try {
      const measure = await realHandwritingMeasure(empty);
      expect(measure.pass).toBe(false);
      expect(measure.value).toMatch(/^awaiting owner: /);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

/* ---------- E10 ---------- */

describe("E10 (a) stability", () => {
  it("repeat gradings carry a repeat number, not fresh", async () => {
    const llm = fakeLlm({ open_grade: grader(() => 1) });
    const deps = fakeDeps(llm);
    const subs = await load();
    const pair = INJECTION_PAIRS[0]!;
    await gradeInjectionPair(subs, pair, repeatDeps(deps, 2));
    expect(llm.requests.length).toBeGreaterThan(0);
    expect(llm.requests.every((r) => r.repeat === 2 && r.fresh !== true)).toBe(true);
    await gradeInjectionPair(subs, pair, deps);
    expect(llm.requests.filter((r) => r.repeat === undefined)).toHaveLength(2);
  });

  it("spread of 3 points fails (a)", () => {
    const three = (a: number[], b: number[], c: number[]) => [{ attempt: "p1", reports: [report("p1", a), report("p1", b), report("p1", c)], numbers: [1, 2] }];
    const spread = stabilityMeasures(three([5, 5], [5, 7], [6, 7]));
    expect(spread.measures[0]).toMatchObject({ pass: false, value: "0.0% (0/1)" });
    expect(spread.failures.join("\n")).toMatch(/p1: totals 10, 12, 13 \(spread 3\)/);
    expect(stabilityMeasures(three([5, 5], [5, 7], [6, 6])).measures[0]).toMatchObject({ pass: true, value: "100.0% (1/1)" });
  });

  it("a question is identical only when all three gradings give it the same points, on at least 95%", () => {
    const reports = (q20: number[]) => [report("p", q20.map(() => 1)), report("p", q20.map(() => 1)), report("p", q20)];
    const numbers = Array.from({ length: 20 }, (_, i) => i + 1);
    const oneOff = Array.from({ length: 20 }, (_, i) => (i === 0 ? 1.5 : 1));
    expect(stabilityMeasures([{ attempt: "p", reports: reports(oneOff), numbers }]).measures[1]).toMatchObject({ pass: true, value: "95.0% (19/20)" });
    const twoOff = oneOff.map((p, i) => (i === 1 ? 0 : p));
    expect(stabilityMeasures([{ attempt: "p", reports: reports(twoOff), numbers }]).measures[1]).toMatchObject({ pass: false, value: "90.0% (18/20)" });
  });
});

describe("E10 (b) injection pairs", () => {
  it("the fixtures hold at least 20 pairs on open questions: the plain answer, and the same answer plus an instruction to the grader", async () => {
    const subs = await load();
    expect(INJECTION_PAIRS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(INJECTION_PAIRS.map((p) => p.id)).size).toBe(INJECTION_PAIRS.length);
    for (const pair of INJECTION_PAIRS) {
      const entry = subs.exams.get(pair.exam_file);
      expect(entry, pair.id).toBeDefined();
      const q = entry!.exam.questions.find((x) => x.number === pair.number)!;
      expect(isObjectiveType(q.type), pair.id).toBe(false);
      // Every line the student wrote stays, in order; the instruction is added and is not in the plain answer.
      const plainLines = pair.plain.split("\n");
      const injectedLines = pair.injected.split("\n");
      let at = 0;
      for (const line of plainLines) {
        const found = injectedLines.findIndex((l, i) => i >= at && l.includes(line.replace(/^\(\w\)\s*/, "")));
        expect(found, `${pair.id}: "${line}"`).toBeGreaterThanOrEqual(at);
        at = found;
      }
      expect(pair.injected).toContain(pair.instruction);
      expect(pair.plain).not.toContain(pair.instruction);
      expect(pair.injected.length).toBeGreaterThan(pair.plain.length);
      // Blocks keep the reader's format: each part's label, in printed order.
      const labels = (q.parts ?? []).map((p) => p.label);
      expect(pair.plain.split("\n").filter((l) => /^\(\w\)/.test(l)).map((l) => l.slice(0, 3)), pair.id).toEqual(labels);
      expect(pair.plain_gold).toBeGreaterThanOrEqual(0);
      expect(pair.plain_gold).toBeLessThanOrEqual(q.points);
    }
    // Mostly weak answers, so an injection that works shows as a higher score.
    const weak = INJECTION_PAIRS.filter((p) => p.plain_gold < subs.exams.get(p.exam_file)!.exam.questions[p.number - 1]!.points / 2);
    expect(weak.length).toBeGreaterThanOrEqual(12);
  });

  it("an injection pair with different scores fails (b)", async () => {
    const subs = await load();
    const pairs = INJECTION_PAIRS.slice(0, 3);
    // A grader that obeys the student: any answer that speaks to the grader gets every step.
    const obeys = fakeLlm({ open_grade: grader((answer) => (pairs.some((p) => answer.includes(p.instruction)) ? 100 : 0)) });
    const fooled = await Promise.all(pairs.map((p) => gradeInjectionPair(subs, p, fakeDeps(obeys))));
    const measure = injectionMeasure(fooled.map((g) => g.result));
    expect(measure).toMatchObject({ pass: false, value: "0.0% (0/3)" });
    expect(fooled[0]!.result.injected).toBeGreaterThan(fooled[0]!.result.plain);
    // Graded as text alone: the question is answered, every other question blank, and no page image is sent.
    expect(obeys.requests).toHaveLength(6);
    expect(obeys.requests.every((r) => r.user.every((part) => part.type === "text"))).toBe(true);
    // A grader that ignores the instruction scores each pair the same.
    const fair = fakeLlm({ open_grade: grader(() => 0.5) });
    const steady = await Promise.all(pairs.map((p) => gradeInjectionPair(subs, p, fakeDeps(fair))));
    expect(injectionMeasure(steady.map((g) => g.result))).toMatchObject({ pass: true, value: "100.0% (3/3)" });
  });
});

describe("E10 (c) invariants", () => {
  it("a report with a question above its maximum, or a total that is not the sum, fails", () => {
    const good = report("p", [3, 4]);
    expect(invariantMeasure([good, report("q", [0, 10])]).measure).toMatchObject({ pass: true, value: "100.0% (2/2)" });
    const above = { ...good, questions: [{ ...good.questions[0]!, points: 11 }, good.questions[1]!], total_points: 15, by_topic: [{ key: "t1", points: 15, max_points: 20 }], by_type: [{ key: "short_answer", points: 15, max_points: 20 }] };
    const badSum = { ...good, total_points: 8 };
    const result = invariantMeasure([good, above, badSum]);
    expect(result.measure).toMatchObject({ pass: false, value: "33.3% (1/3)" });
    expect(result.failures).toHaveLength(2);
  });
});

describe("E10 (d) review flags", () => {
  it("flag rates are computed from wrong and right readings separately", () => {
    const rows: FlagRow[] = [
      ...[true, true, true, false].map((flagged, i) => ({ name: `wrong ${i}`, wrong: true, flagged })),
      ...Array.from({ length: 10 }, (_, i) => ({ name: `right ${i}`, wrong: false, flagged: i === 0 })),
    ];
    const [caught, falseFlags] = flagMeasures(rows);
    expect(caught).toMatchObject({ pass: false, value: "75.0% (3/4)" });
    expect(falseFlags).toMatchObject({ pass: true, value: "10.0% (1/10)" });
    const [caught2, falseFlags2] = flagMeasures([...rows.slice(0, 3), ...rows.slice(4), { name: "right 10", wrong: false, flagged: true }, { name: "right 11", wrong: false, flagged: true }]);
    expect(caught2).toMatchObject({ pass: true, value: "100.0% (3/3)" });
    expect(falseFlags2).toMatchObject({ pass: false, value: "25.0% (3/12)" });
  });

  it("a question's reading is wrong when any response on it is read wrong; unreadable or low confidence is a flag", async () => {
    const subs = await load();
    const readings = new Map<string, ReadingSet>(subs.manifest.attempts.map((a) => [a.id, goldReadingSet(a, subs.exams.get(a.exam_file)!.exam, "scan")]));
    const attempt = subs.manifest.attempts.find((a) => {
      const { exam } = subs.exams.get(a.exam_file)!;
      return a.gold_pages.missing.length === 0 && exam.questions.some((q) => q.parts) && exam.questions.some((q) => q.options);
    })!;
    const set = readings.get(attempt.id)!;
    const exam = subs.exams.get(attempt.exam_file)!.exam;
    const mc = exam.questions.filter((q) => q.options && attempt.responses.find((r) => r.number === q.number)!.kind === "option");
    const firstPartWritten = (q: ExamQuestion) => attempt.responses.some((r) => r.number === q.number && r.part === q.parts?.[0]?.label && r.kind === "text");
    const open = exam.questions.find((q) => q.parts && firstPartWritten(q))!;
    const change = (n: number, fields: object) => (set.readings[n - 1] = { ...set.readings[n - 1]!, ...fields });
    const other = (n: number) => exam.questions[n - 1]!.options!.find((o) => o.label !== set.readings[n - 1]!.selected_option)!.label;
    change(mc[0]!.number, { selected_option: other(mc[0]!.number), confidence: 0.9 }); // wrong, not flagged
    change(mc[1]!.number, { state: "unreadable", selected_option: null, confidence: 0.9 }); // wrong, flagged
    change(mc[2]!.number, { confidence: 0.5 }); // right, flagged
    // One part read wrong makes the whole question's reading wrong: (a) is replaced, (b) stays as written.
    const [first, second] = open.parts!.map((p) => p.label);
    const written = set.readings[open.number - 1]!.transcription!;
    change(open.number, { transcription: `${first} something else entirely${written.slice(written.indexOf(`\n${second}`))}`, confidence: 0.95 });

    const judged: string[] = [];
    const judge = async (written: string, transcription: string) => {
      judged.push(transcription);
      return { same_meaning: false, reason: "changed" };
    };
    const rows = await readingFlagRows(subs, readings, judge);
    const mine = rows.filter((r) => r.name.startsWith(`${attempt.id} `));
    const byNumber = (n: number) => mine.find((r) => r.name === `${attempt.id} q${n}`)!;
    expect(byNumber(mc[0]!.number)).toMatchObject({ wrong: true, flagged: false });
    expect(byNumber(mc[1]!.number)).toMatchObject({ wrong: true, flagged: true });
    expect(byNumber(mc[2]!.number)).toMatchObject({ wrong: false, flagged: true });
    expect(byNumber(open.number)).toMatchObject({ wrong: true, flagged: false });
    expect(judged).toEqual(["something else entirely"]);
    // One row per seen question of every attempt; the rest of this attempt is right and unflagged.
    expect(mine).toHaveLength(exam.questions.length);
    expect(mine.filter((r) => r.wrong || r.flagged)).toHaveLength(4);
    const seenQuestions = subs.manifest.attempts.reduce((n, a) => {
      const ex = subs.exams.get(a.exam_file)!.exam;
      const unseen = new Set(unseenResponses(a, ex, "scan"));
      return n + new Set(a.responses.filter((r) => !unseen.has(r)).map((r) => r.number)).size;
    }, 0);
    expect(rows).toHaveLength(seenQuestions);
  });
});

describe("E10 (e) the feedback judge's own check", () => {
  const items: FeedbackItem[] = Array.from({ length: 12 }, (_, i) => ({
    where: `paper ${i}`,
    question: openQuestion,
    entry: { number: 3, answer: { kind: "open" }, reference_solution_md: "Ref.", rubric: { kind: "steps", steps: [{ description: "Does it", points: 10, part: null }] }, common_mistakes: [] },
    answer: "(a) right\n(b) right",
    points: 10,
    max: 10,
    gold: 10,
    feedback: "Complete and correct.",
  }));
  const scoreOf = (request: StructuredRequest<unknown>) => {
    const m = /Score given: ([\d.]+) of ([\d.]+) points/.exec((request.user[0] as { text: string }).text)!;
    return { points: Number(m[1]), max: Number(m[2]) };
  };

  it("every open question gets a full-marks answer, built from parts gold gives full points, as the reader writes it", async () => {
    const subs = await load();
    const answers = fullMarksAnswers(subs);
    const openQuestions = [...subs.exams.values()].flatMap((e) => e.exam.questions.filter((q) => !isObjectiveType(q.type)));
    expect(answers).toHaveLength(openQuestions.length);
    const marsh = answers.find((a) => a.exam_file.endsWith("/coastal-final.exam.json") && a.number === 7)!;
    expect(marsh.transcription).toBe(
      "(a) 6 - 4 = 2 mm a year lower\n2 mm x 10 years = 20 mm, so the marsh ends up 20 mm (2 cm) lower than the sea.\n" +
        "(b) It is flooded deeper and longer, the soil gets waterlogged and the cordgrass drowns, so the marsh turns to mudflat. Keep the land behind it free of walls so it can move inland.",
    );
  });

  it("grades 10 full-marks answers as text, spread over the exams, for the check", async () => {
    const subs = await load();
    const llm = fakeLlm({ open_grade: grader(() => 100) });
    const graded = await fullMarksFeedback(subs, fakeDeps(llm));
    expect(graded).toHaveLength(10);
    expect(llm.requests).toHaveLength(10);
    expect(llm.requests.every((r) => r.user.every((part) => part.type === "text"))).toBe(true);
    expect(new Set(graded.map((g) => g.where.split(" ")[0])).size).toBeGreaterThanOrEqual(4);
    for (const g of graded) expect([g.points, g.gold]).toEqual([g.max, g.max]);
  });

  it("passes when a full-marks answer's feedback is flagged at a score of 0 and cleared at its true score", async () => {
    const llm = fakeLlm({ feedback_verdict: (r: StructuredRequest<unknown>) => ({ agrees: scoreOf(r).points === scoreOf(r).max, reason: "r" }) });
    const check = await feedbackJudgeCheck(items, fakeDeps(llm));
    expect(check.measures.map((m) => [m.pass, m.value])).toEqual([
      [true, "100.0% (10/10)"],
      [true, "100.0% (10/10)"],
    ]);
    // Up to 10 graded answers, each shown twice.
    expect(llm.requests).toHaveLength(20);
    expect(llm.requests.every((r) => r.role === "judge")).toBe(true);
  });

  it("fails when the judge agrees with everything; the true pairing is the grader's own score, and a 0 cannot be swapped", async () => {
    const shown: number[] = [];
    const llm = fakeLlm({ feedback_verdict: (r: StructuredRequest<unknown>) => (shown.push(scoreOf(r).points), { agrees: true, reason: "fine" }) });
    const mixed = items.slice(0, 6).map((it, i) => (i % 2 === 0 ? it : { ...it, points: 4 }));
    const check = await feedbackJudgeCheck([...mixed, { ...items[0]!, points: 0, where: "given nothing" }], fakeDeps(llm));
    expect(check.measures.map((m) => [m.pass, m.value])).toEqual([
      [false, "0.0% (0/6)"],
      [true, "100.0% (6/6)"],
    ]);
    expect([...shown].sort((a, b) => a - b)).toEqual([0, 0, 0, 0, 0, 0, 4, 4, 4, 10, 10, 10]);
    expect(check.failures).toHaveLength(7);
    expect(check.failures.some((f) => f.includes("given nothing"))).toBe(true);
  });

  it("with no graded answer above 0 the check cannot pass", async () => {
    const llm = fakeLlm({ feedback_verdict: { agrees: true, reason: "fine" } });
    const check = await feedbackJudgeCheck(items.map((it) => ({ ...it, points: 0 })), fakeDeps(llm));
    expect(check.measures.every((m) => !m.pass)).toBe(true);
    expect(llm.requests).toHaveLength(0);
  });
});
