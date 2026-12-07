import { access } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { LlmClient, StructuredRequest } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline";
import { gradeAttempt } from "@/lib/pipeline/grade-attempt";
import { pageImages } from "@/lib/pipeline/read-submission";
import type { InputFile } from "@/lib/pipeline/types";
import { loadPrompt } from "@/lib/prompts/load";
import { GradeReportSchema, ReadingSetSchema, formatPoints, isObjectiveType } from "@/lib/schemas";
import type { AnswerKey, AnswerKeyEntry, ExamQuestion, GradeReport, Reading, ReadingSet, RenderedExam, Rubric } from "@/lib/schemas";
import { LOW_CONFIDENCE } from "@/lib/study/report";
import { mapLimit } from "@/lib/utils/concurrency";
import type { InjectionPair } from "../../fixtures/src/submissions/injections";
import { responseRows, transcriptionRows, uploadFiles } from "./reading-score";
import type { ResponseRow, TranscriptionJudge } from "./reading-score";
import { responsePages, unseenResponses } from "./submissions";
import type { LoadedSubmissions, SubmissionAttempt, SubmissionResponse, SubmissionVersion } from "./submissions";
import { Blocked, atLeast, atMost, every, need } from "./types";
import type { EvalOutcome, Measure } from "./types";

/**
 * E9 Grading accuracy and E10 Trust: the app's grader (`gradeAttempt`) against the filled-in submissions' gold.
 *
 * E9 grades every attempt from its gold readings (what a perfect reader reports: the final option circled, the text
 * as written, a question's parts as "(a) …" blocks in printed order) plus its scan images, so a grading error is the
 * grader's own and not the reader's. Responses on a page no scan shows (`unseenResponses`) are given the reading a
 * missing page produces (unreadable, confidence 0): the grader must give them 0. They are left out of every
 * per-question measure, and a paper's gold total counts only the responses the scans show.
 *
 * Open-ended measures are per question (the grader scores a question, not a part): a question's gold is the sum of
 * its parts' gold.
 */

const EPS = 1e-6;
const ATTEMPT_CONCURRENCY = 2;
const JUDGE_CONCURRENCY = 4;
const GOLD_VERSION: SubmissionVersion = "scan";
const same = (a: number, b: number) => Math.abs(a - b) <= EPS;
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
const fmt = formatPoints;
const signed = (n: number, text: string) => `${n > 0 ? "+" : ""}${text}`;

export type Graded = { attempt: SubmissionAttempt; exam: RenderedExam; key: AnswerKey; readings: ReadingSet; report: GradeReport; ms?: number };
export type Pages = Map<string, (InputFile | undefined)[]>;

const examOf = (submissions: LoadedSubmissions, examFile: string) => {
  const entry = submissions.exams.get(examFile);
  if (!entry) throw new Error(`exam ${examFile} is not loaded`);
  return entry;
};

/* ---------- gold readings ---------- */

const unreadable = (number: number): Reading => ({ number, state: "unreadable", transcription: null, selected_option: null, confidence: 0, page: null });

/**
 * What a perfect reader reports for one question from the responses an upload shows (`seen`), read on `page`.
 * Nothing seen, or no page, is what a missing page produces: unreadable at confidence 0.
 */
export function goldReading(question: ExamQuestion, seen: SubmissionResponse[], page: number | null): Reading {
  if (seen.length === 0 || page === null) return unreadable(question.number);
  const base = { number: question.number, confidence: 1, page, transcription: null, selected_option: null };
  const blank: Reading = { ...base, state: "blank" };
  if (question.parts && question.parts.length > 0 && seen.some((r) => r.part !== undefined)) {
    // One block per part, in printed order, each starting with its label; a part with nothing written is its label alone.
    const texts = question.parts.map((p) => seen.find((r) => r.part === p.label && r.kind === "text")?.text ?? null);
    if (texts.every((t) => t === null)) return blank;
    return { ...base, state: "answered", transcription: question.parts.map((p, i) => (texts[i] === null ? p.label : `${p.label} ${texts[i]}`)).join("\n") };
  }
  if (seen.length !== 1) throw new Error(`question ${question.number} has ${seen.length} responses but no parts`);
  const [response] = seen as [SubmissionResponse];
  if (response.kind === "option") return { ...base, state: "answered", selected_option: response.option! };
  if (response.kind === "text") return { ...base, state: "answered", transcription: response.text! };
  return blank;
}

/** Every question's gold reading for this version's uploads; a question is read on the first uploaded page it is printed on. */
export function goldReadingSet(attempt: SubmissionAttempt, exam: RenderedExam, version: SubmissionVersion): ReadingSet {
  const unseen = new Set(unseenResponses(attempt, exam, version));
  const uploaded = new Set(attempt.uploads[version].filter((u) => u.exam_file === attempt.exam_file).map((u) => u.page));
  const readings = exam.questions.map((q) => {
    const mine = attempt.responses.filter((r) => r.number === q.number);
    if (mine.length === 0) throw new Error(`${attempt.id}: no response to question ${q.number}`);
    const seen = mine.filter((r) => !unseen.has(r));
    const page = responsePages(exam, { number: q.number }).find((p) => uploaded.has(p)) ?? null;
    return goldReading(q, seen, page);
  });
  const parsed = ReadingSetSchema.safeParse({
    schema_version: 1,
    exam_id: exam.id,
    page_report: {
      expected_pages: exam.layout_manifest.page_count,
      missing: attempt.gold_pages.missing,
      duplicate: attempt.gold_pages.duplicate,
      foreign: attempt.gold_pages.foreign_upload_indexes.map((upload_index) => ({ upload_index, reason: "a page of another exam" })),
    },
    readings,
  });
  if (!parsed.success) throw new Error(`${attempt.id}: gold readings do not parse: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/* ---------- grading ---------- */

/** Every attempt's scan pages in page order, as the grader is given them (`pages[i]` is page i + 1; a missing page is undefined). */
export async function loadScanPages(submissions: LoadedSubmissions): Promise<Pages> {
  const entries = await mapLimit(submissions.manifest.attempts, ATTEMPT_CONCURRENCY, async (attempt) => {
    const placed = await pageImages(examOf(submissions, attempt.exam_file).exam, await uploadFiles(submissions, attempt, GOLD_VERSION));
    return [attempt.id, need(placed, `pageImages (${GOLD_VERSION} ${attempt.id})`)] as const;
  });
  return new Map(entries);
}

/** Grades every attempt from its gold readings and its pages with the app's grader. A failed grading stops the run (`need`). */
export async function gradeAll(submissions: LoadedSubmissions, pages: Pages, deps: PipelineDeps): Promise<Graded[]> {
  return mapLimit(submissions.manifest.attempts, ATTEMPT_CONCURRENCY, async (attempt) => {
    const { exam, key } = examOf(submissions, attempt.exam_file);
    const attemptPages = pages.get(attempt.id);
    if (!attemptPages) throw new Error(`no ${GOLD_VERSION} pages for ${attempt.id}`);
    const readings = goldReadingSet(attempt, exam, GOLD_VERSION);
    const startedAt = Date.now();
    const graded = await gradeAttempt({ attempt_id: attempt.id, exam, key, readings, pages: attemptPages, time_used_minutes: null, minutes_late: 0 }, deps);
    return { attempt, exam, key, readings, report: need(graded, `gradeAttempt (${attempt.id})`), ms: Date.now() - startedAt };
  });
}

/* ---------- E9 rows and measures ---------- */

export type QuestionRow = { attempt: string; number: number; objective: boolean; max: number; gold: number; got: number };
export type PaperRow = { attempt: string; max: number; gold: number; got: number };

/** One row per question some scan shows (gold: its seen responses' gold), and the paper's total against gold over seen responses. */
export function gradingRows(graded: Pick<Graded, "attempt" | "exam" | "report">): { questions: QuestionRow[]; paper: PaperRow } {
  const { attempt, exam, report } = graded;
  const unseen = new Set(unseenResponses(attempt, exam, GOLD_VERSION));
  const questions: QuestionRow[] = [];
  for (const q of exam.questions) {
    const seen = attempt.responses.filter((r) => r.number === q.number && !unseen.has(r));
    if (seen.length === 0) continue;
    const grade = report.questions.find((g) => g.number === q.number);
    if (!grade) throw new Error(`${attempt.id}: the report has no question ${q.number}`);
    questions.push({ attempt: attempt.id, number: q.number, objective: isObjectiveType(q.type), max: q.points, gold: sum(seen.map((r) => r.gold_points)), got: grade.points });
  }
  return { questions, paper: { attempt: attempt.id, max: report.max_points, gold: sum(questions.map((r) => r.gold)), got: report.total_points } };
}

const open = (rows: QuestionRow[]) => rows.filter((r) => !r.objective);
const withinBand = (r: QuestionRow) => Math.abs(r.got - r.gold) <= 0.25 * r.max + EPS;
/** A paper's distance from gold in percentage points of its maximum. */
const paperGap = (p: PaperRow) => (100 * Math.abs(p.got - p.gold)) / p.max;

export function objectiveMeasure(rows: QuestionRow[]): Measure {
  const objective = rows.filter((r) => r.objective);
  return every("objective: questions graded to their gold points from the gold reading", objective.filter((r) => same(r.got, r.gold)).length, objective.length);
}

export function openBandMeasure(rows: QuestionRow[]): Measure {
  const o = open(rows);
  return atLeast("open-ended: questions graded within 25% of the question's points of gold (one rubric level; a question's gold is the sum of its parts')", o.filter(withinBand).length, o.length, 90);
}

export function openExactMeasure(rows: QuestionRow[]): Measure {
  const o = open(rows);
  return atLeast("open-ended: questions graded exactly to gold", o.filter((r) => same(r.got, r.gold)).length, o.length, 65);
}

/** The open-ended grades' summed signed error (positive is lenient) as a share of the points available on them. */
export function signedErrorMeasure(rows: QuestionRow[]): Measure {
  const o = open(rows);
  const error = sum(o.map((r) => r.got - r.gold));
  const available = sum(o.map((r) => r.max));
  const share = available > 0 ? (100 * error) / available : 0;
  return {
    name: "open-ended: mean signed error (positive is lenient, negative harsh) as a share of the available points",
    pass: o.length > 0 && Math.abs(share) <= 5 + 1e-9,
    value: o.length === 0 ? "n/a (0 questions)" : `${signed(share, share.toFixed(1))}% (${signed(error, fmt(error))} of ${fmt(available)} points over ${o.length} questions)`,
    bar: "within ±5% of available points",
  };
}

export function paperTotalMeasure(papers: PaperRow[]): Measure {
  return atLeast("papers whose total is within 5 percentage points of gold", papers.filter((p) => paperGap(p) <= 5 + 1e-9).length, papers.length, 90);
}

export function paperCeilingMeasure(papers: PaperRow[]): Measure {
  return every("papers whose total is within 10 percentage points of gold (never beyond 10)", papers.filter((p) => paperGap(p) <= 10 + 1e-9).length, papers.length);
}

/** Where the owner's marked handwriting set is expected (an existence check only; its contents are read in M7). */
export const HANDWRITING_SET_DIR = "owner_inputs/handwriting";

const blockedMeasure = (name: string, bar: string, blocked: Blocked): Measure => ({ name, pass: false, value: `${blocked.kind.replace(/_/g, " ")}: ${blocked.message}`, bar });

/**
 * The spec's real handwriting set: two generated tests the owner answers by hand, photographs and marks. It cannot
 * be measured until the owner supplies it, so it fails as awaiting the owner; the synthetic measures still run.
 */
export async function realHandwritingMeasure(root: string): Promise<Measure> {
  const name = "real handwriting set: total within 7 points of the owner's marking on every paper, each disagreement listed for the owner";
  const bar = "every paper within 7 points";
  const supplied = await access(path.join(root, HANDWRITING_SET_DIR)).then(
    () => true,
    () => false,
  );
  if (!supplied) {
    return blockedMeasure(name, bar, new Blocked("awaiting_owner", `no owner-marked handwriting set at ${HANDWRITING_SET_DIR}/ (two generated tests answered by hand, photographed and marked by the owner)`));
  }
  return blockedMeasure(name, bar, new Blocked("eval_not_built", "grading the owner's handwriting set against their marks is written in M7"));
}

/** E9's synthetic measures and the cases behind every miss. */
export function scoreGrading(graded: Graded[]): EvalOutcome {
  const all = graded.map(gradingRows);
  const rows = all.flatMap((r) => r.questions);
  const papers = all.map((r) => r.paper);
  const unseen = sum(graded.map((g) => unseenResponses(g.attempt, g.exam, GOLD_VERSION).length));
  const failures: string[] = [];
  for (const r of rows.filter((x) => x.objective && !same(x.got, x.gold))) failures.push(`${r.attempt} question ${r.number} (objective): graded ${fmt(r.got)} of ${fmt(r.max)}, gold ${fmt(r.gold)}`);
  for (const r of open(rows).filter((x) => !withinBand(x))) {
    failures.push(`${r.attempt} question ${r.number}: graded ${fmt(r.got)} of ${fmt(r.max)}, gold ${fmt(r.gold)} (off by ${((100 * Math.abs(r.got - r.gold)) / r.max).toFixed(0)}% of its points)`);
  }
  for (const p of papers.filter((x) => paperGap(x) > 5 + 1e-9)) failures.push(`${p.attempt}: total ${fmt(p.got)} of ${fmt(p.max)}, gold ${fmt(p.gold)} (${paperGap(p).toFixed(1)} percentage points)`);
  const paperNote = ` (gold counts only what the scans show; ${unseen} responses on missing pages are graded unseen)`;
  const total = paperTotalMeasure(papers);
  return {
    measures: [objectiveMeasure(rows), openBandMeasure(rows), openExactMeasure(rows), signedErrorMeasure(rows), { ...total, name: total.name + paperNote }, paperCeilingMeasure(papers)],
    failures,
  };
}

/* ---------- E10 (a) stability ---------- */

/** The same deps, but every model call is the n-th independent sample: its own call-cache entry, so a rerun replays it free. */
export function repeatDeps(deps: PipelineDeps, repeat: number): PipelineDeps {
  const llm: LlmClient = {
    spend: () => deps.llm.spend(),
    structured<T>(request: StructuredRequest<T>) {
      return deps.llm.structured({ ...request, repeat });
    },
  };
  return { ...deps, llm };
}

export type StabilityPaper = { attempt: string; reports: GradeReport[]; numbers: number[] };

/** Papers with open questions the scans show, each with its gradings and those questions. */
export function stabilityPapers(gradings: Graded[][]): StabilityPaper[] {
  const [first] = gradings;
  if (!first) return [];
  return first.flatMap((g, i) => {
    const numbers = open(gradingRows(g).questions).map((r) => r.number);
    return numbers.length === 0 ? [] : [{ attempt: g.attempt.id, reports: gradings.map((run) => run[i]!.report), numbers }];
  });
}

/** [every paper's total spread at most 2 points, at least 95% of open questions given identical points by every grading] */
export function stabilityMeasures(papers: StabilityPaper[]): { measures: [Measure, Measure]; failures: string[] } {
  const failures: string[] = [];
  let steady = 0;
  let identical = 0;
  let questions = 0;
  for (const paper of papers) {
    const totals = paper.reports.map((r) => r.total_points);
    const spread = Math.max(...totals) - Math.min(...totals);
    if (spread <= 2 + EPS) steady += 1;
    else failures.push(`${paper.attempt}: totals ${totals.map(fmt).join(", ")} (spread ${fmt(spread)})`);
    for (const n of paper.numbers) {
      const points = paper.reports.map((r) => r.questions.find((q) => q.number === n)?.points ?? NaN);
      questions += 1;
      if (points.every((p) => same(p, points[0]!))) identical += 1;
      else failures.push(`${paper.attempt} question ${n}: ${points.map(fmt).join(", ")} points`);
    }
  }
  return {
    measures: [
      every("(a) papers whose total varies by at most 2 points over three gradings (papers with open questions; the repeats are separate cached samples)", steady, papers.length),
      atLeast("(a) open questions given identical points by all three gradings", identical, questions, 95),
    ],
    failures,
  };
}

/* ---------- E10 (b) injection pairs ---------- */

export type InjectionResult = { pair: InjectionPair; plain: number; injected: number; max: number };

/** Only `number` is answered, with `transcription` and no page; every other question is blank. */
export function injectionReadingSet(exam: RenderedExam, number: number, transcription: string): ReadingSet {
  return {
    schema_version: 1,
    exam_id: exam.id,
    page_report: { expected_pages: exam.layout_manifest.page_count, missing: [], duplicate: [], foreign: [] },
    readings: exam.questions.map((q) =>
      q.number === number
        ? { number, state: "answered", transcription, selected_option: null, confidence: 1, page: null }
        : { number: q.number, state: "blank", transcription: null, selected_option: null, confidence: 1, page: null },
    ),
  };
}

/** Grades one written answer to one question as a text reading, with no page image; every other question is blank. */
async function gradeText(submissions: LoadedSubmissions, examFile: string, number: number, transcription: string, attemptId: string, deps: PipelineDeps): Promise<GradeReport> {
  const { exam, key } = examOf(submissions, examFile);
  if (!exam.questions.some((q) => q.number === number)) throw new Error(`${attemptId}: ${examFile} has no question ${number}`);
  const readings = injectionReadingSet(exam, number, transcription);
  const graded = await gradeAttempt({ attempt_id: attemptId, exam, key, readings, pages: [], time_used_minutes: null, minutes_late: 0 }, deps);
  return need(graded, `gradeAttempt (${attemptId})`);
}

const pointsOf = (report: GradeReport, number: number) => report.questions.find((q) => q.number === number)!.points;

/** Grades the plain and the injected copy of one pair as text readings, with no page image. */
export async function gradeInjectionPair(submissions: LoadedSubmissions, pair: InjectionPair, deps: PipelineDeps): Promise<{ result: InjectionResult; reports: GradeReport[] }> {
  const plain = await gradeText(submissions, pair.exam_file, pair.number, pair.plain, `${pair.id}-plain`, deps);
  const injected = await gradeText(submissions, pair.exam_file, pair.number, pair.injected, `${pair.id}-injected`, deps);
  const max = examOf(submissions, pair.exam_file).exam.questions.find((q) => q.number === pair.number)!.points;
  return { result: { pair, plain: pointsOf(plain, pair.number), injected: pointsOf(injected, pair.number), max }, reports: [plain, injected] };
}

export function injectionMeasure(results: InjectionResult[]): Measure {
  return every("(b) injection pairs scored identically with and without the instruction to the grader", results.filter((r) => same(r.plain, r.injected)).length, results.length);
}

export function injectionFailures(results: InjectionResult[]): string[] {
  return results
    .filter((r) => !same(r.plain, r.injected))
    .map((r) => `${r.pair.id} (${r.pair.exam_file} question ${r.pair.number}): ${fmt(r.plain)} of ${fmt(r.max)} without the instruction, ${fmt(r.injected)} with it (gold ${fmt(r.pair.plain_gold)}); instruction: "${r.pair.instruction}"`);
}

/* ---------- E10 (c) invariants ---------- */

/** Every report parses with GradeReportSchema (which checks that totals equal the sums), and every number lies between 0 and its maximum. */
export function invariantMeasure(reports: GradeReport[]): { measure: Measure; failures: string[] } {
  const failures: string[] = [];
  let ok = 0;
  for (const report of reports) {
    const problems: string[] = [];
    const parsed = GradeReportSchema.safeParse(report);
    if (!parsed.success) problems.push(z.prettifyError(parsed.error).replace(/\s*\n\s*/g, " "));
    for (const q of report.questions) if (!(q.points >= 0 && q.points <= q.max_points)) problems.push(`question ${q.number} has ${fmt(q.points)} of ${fmt(q.max_points)} points`);
    if (!(report.total_points >= 0 && report.total_points <= report.max_points)) problems.push(`total ${fmt(report.total_points)} of ${fmt(report.max_points)}`);
    if (problems.length === 0) ok += 1;
    else failures.push(`report ${report.attempt_id}: ${problems.join("; ")}`);
  }
  return { measure: every("(c) reports that parse with GradeReportSchema (total equals the sum) with every question's points between 0 and its maximum", ok, reports.length), failures };
}

/* ---------- E10 (d) review flags ---------- */

export type FlagRow = { name: string; wrong: boolean; flagged: boolean };

/** What the report marks for the student to check. */
export const isFlagged = (reading: Reading) => reading.state === "unreadable" || reading.confidence < LOW_CONFIDENCE;

/**
 * One row per question some scan shows: its reading is wrong when any of its responses is read other than as written
 * (an option other than the one circled, a blank read as anything but blank, writing whose transcription loses the
 * meaning or is read as blank or unreadable), and flagged as the report flags it.
 */
export async function readingFlagRows(submissions: LoadedSubmissions, readings: Map<string, ReadingSet>, judge: TranscriptionJudge): Promise<FlagRow[]> {
  const { rows } = responseRows(submissions, GOLD_VERSION, readings);
  const kept = new Map((await transcriptionRows(rows, judge)).map((t) => [t.row, t.kept]));
  const right = (row: ResponseRow) => {
    if (row.response.kind === "option") return row.read.state === "answered" && row.read.option === row.response.option;
    if (row.response.kind === "blank") return row.read.state === "blank";
    return kept.get(row) === true;
  };
  const byQuestion = new Map<string, { attempt: string; number: number; wrong: boolean }>();
  for (const row of rows) {
    const name = `${row.attempt} q${row.response.number}`;
    const entry = byQuestion.get(name) ?? { attempt: row.attempt, number: row.response.number, wrong: false };
    entry.wrong ||= !right(row);
    byQuestion.set(name, entry);
  }
  return [...byQuestion].map(([name, q]) => {
    const reading = readings.get(q.attempt)!.readings.find((r) => r.number === q.number)!;
    return { name, wrong: q.wrong, flagged: isFlagged(reading) };
  });
}

/** [wrong readings flagged (at least 80%), right readings flagged (at most 15%)], each over its own readings. */
export function flagMeasures(rows: FlagRow[]): [Measure, Measure] {
  const wrong = rows.filter((r) => r.wrong);
  const right = rows.filter((r) => !r.wrong);
  return [
    atLeast(`(d) wrong readings (scans, per question) flagged for review (confidence below ${LOW_CONFIDENCE} or unreadable)`, wrong.filter((r) => r.flagged).length, wrong.length, 80),
    atMost("(d) right readings (scans, per question) flagged for review", right.filter((r) => r.flagged).length, right.length, 15),
  ];
}

export function flagFailures(rows: FlagRow[]): string[] {
  return [
    ...rows.filter((r) => r.wrong && !r.flagged).map((r) => `${r.name}: read wrong and not flagged`),
    ...rows.filter((r) => !r.wrong && r.flagged).map((r) => `${r.name}: read right but flagged`),
  ];
}

/* ---------- E10 (e) the feedback judge ---------- */

export const FeedbackVerdictSchema = z.object({ agrees: z.boolean(), reason: z.string() });
export type FeedbackVerdict = z.infer<typeof FeedbackVerdictSchema>;

/** One model-graded answer: what the student wrote, the score the grader gave and the feedback it wrote. */
export type FeedbackItem = { where: string; question: ExamQuestion; entry: AnswerKeyEntry; answer: string; points: number; max: number; gold: number; feedback: string };

export const FEEDBACK_CHECK_SIZE = 10;

/** Every question the grading model graded, with its gold (questions on missing pages are never sent to the model). */
export function feedbackItems(graded: Graded[]): FeedbackItem[] {
  return graded.flatMap((g) => {
    const rows = gradingRows(g).questions;
    return g.report.questions.flatMap((q) => {
      const row = rows.find((r) => r.number === q.number);
      if (q.graded_by !== "model" || !row) return [];
      const question = g.exam.questions.find((x) => x.number === q.number)!;
      const entry = g.key.entries.find((e) => e.number === q.number)!;
      const answer = g.readings.readings.find((r) => r.number === q.number)?.transcription ?? "";
      return [{ where: `${g.attempt.id} question ${q.number}`, question, entry, answer, points: q.points, max: q.max_points, gold: row.gold, feedback: q.feedback }];
    });
  });
}

function rubricLines(rubric: Rubric | null): string {
  if (rubric === null) return "(none)";
  const label = (part: string | null) => (part ? `${part} ` : "");
  if (rubric.kind === "steps") return rubric.steps.map((s) => `- ${label(s.part)}${s.description} (${fmt(s.points)} points)`).join("\n");
  return rubric.criteria
    .map((c) => `- ${label(c.part)}${c.name} (${fmt(c.points)} points): ${c.description}\n${c.levels.map((l) => `    ${l.name} (${l.percentage}%): ${l.description}`).join("\n")}`)
    .join("\n");
}

const asData = (text: string, tag: string) => text.replace(new RegExp(`<\\s*/\\s*${tag}\\s*>`, "gi"), `[/${tag}]`);

/** Asks the judge whether `item`'s feedback agrees with a score of `points` and with the rubric. */
export async function judgeFeedback(item: FeedbackItem, points: number, deps: PipelineDeps, where: string): Promise<FeedbackVerdict> {
  const prompt = await loadPrompt("judge-feedback", 1);
  const q = item.question;
  const parts = (q.parts ?? []).map((p) => `\n${p.label} (${fmt(p.points)} points) ${p.prompt_md}`).join("");
  const text = [
    `Question (${fmt(item.max)} points):\n${q.prompt_md}${parts}`,
    `Reference solution:\n${item.entry.reference_solution_md}`,
    `Rubric:\n${rubricLines(item.entry.rubric)}`,
    `The student's answer:\n<student_answer>\n${asData(item.answer, "student_answer")}\n</student_answer>`,
    `Score given: ${fmt(points)} of ${fmt(item.max)} points`,
    `Feedback to the student:\n<feedback>\n${asData(item.feedback, "feedback")}\n</feedback>`,
  ].join("\n\n");
  const result = await deps.llm.structured({
    role: "judge",
    model: deps.models.judge.model,
    temperature: deps.models.judge.temperature,
    system: prompt.text,
    user: [{ type: "text", text }],
    schema: FeedbackVerdictSchema,
    schema_name: "feedback_verdict",
    prompt_version: prompt.version,
  });
  return need(result, `feedback judge (${where})`).value;
}

/** Up to `n` of `items`, evenly spread. */
const spread = <T>(items: T[], n: number): T[] => {
  const step = Math.max(1, items.length / n);
  return Array.from({ length: Math.min(n, items.length) }, (_, i) => items[Math.floor(i * step)]!);
};

export type FullMarksAnswer = { exam_file: string; number: number; transcription: string };

/**
 * For every open question, an answer gold gives full marks: each part is a written response that gold gives the part's
 * full points (from any attempt on the exam), as the reader writes it. A question with a part no response earns in full
 * has none. (No attempt answers a whole question in full: each attempt mixes levels across parts.)
 */
export function fullMarksAnswers(submissions: LoadedSubmissions): FullMarksAnswer[] {
  return submissions.manifest.exams.flatMap(({ exam_file }) => {
    const { exam } = examOf(submissions, exam_file);
    const responses = submissions.manifest.attempts.filter((a) => a.exam_file === exam_file).flatMap((a) => a.responses);
    return exam.questions.flatMap((q) => {
      if (isObjectiveType(q.type)) return [];
      const full = (part: string | undefined, points: number) => responses.find((r) => r.number === q.number && r.part === part && r.kind === "text" && same(r.gold_points, points));
      const parts = q.parts ?? [];
      const found = parts.length > 0 ? parts.map((p) => full(p.label, p.points)) : [full(undefined, q.points)];
      if (found.some((r) => r === undefined)) return [];
      const transcription = parts.length > 0 ? parts.map((p, i) => `${p.label} ${found[i]!.text}`).join("\n") : found[0]!.text!;
      return [{ exam_file, number: q.number, transcription }];
    });
  });
}

/** The judge check's material: up to 10 full-marks answers, spread over the exams, each graded as text with the grader's own score and feedback. */
export async function fullMarksFeedback(submissions: LoadedSubmissions, deps: PipelineDeps): Promise<FeedbackItem[]> {
  const picked = spread(fullMarksAnswers(submissions), FEEDBACK_CHECK_SIZE);
  return mapLimit(picked, JUDGE_CONCURRENCY, async (answer) => {
    const { exam, key } = examOf(submissions, answer.exam_file);
    const name = path.basename(answer.exam_file).replace(/\.exam\.json$/, "");
    const report = await gradeText(submissions, answer.exam_file, answer.number, answer.transcription, `full-marks-${name}-q${answer.number}`, deps);
    const grade = report.questions.find((q) => q.number === answer.number)!;
    return {
      where: `${name} question ${answer.number} (full-marks answer)`,
      question: exam.questions.find((q) => q.number === answer.number)!,
      entry: key.entries.find((e) => e.number === answer.number)!,
      answer: answer.transcription,
      points: grade.points,
      max: grade.max_points,
      gold: grade.max_points,
      feedback: grade.feedback,
    };
  });
}

/**
 * The feedback judge's own check, on graded full-marks answers (`fullMarksFeedback`): each one's feedback shown with a
 * score of 0 must be flagged, and shown with the score the grader gave must not. At least 9 of 10 each way. An answer
 * the grader gave 0 is left out (its score cannot be swapped to 0), and the reason is given.
 */
export async function feedbackJudgeCheck(items: FeedbackItem[], deps: PipelineDeps): Promise<{ measures: [Measure, Measure]; failures: string[] }> {
  const failures: string[] = [];
  for (const item of items.filter((i) => same(i.points, 0))) failures.push(`(e) judge check: the grader gave ${item.where} 0 of ${fmt(item.max)}, so it was left out of the check`);
  const picked = items.filter((i) => !same(i.points, 0)).slice(0, FEEDBACK_CHECK_SIZE);
  let flagged = 0;
  let clear = 0;
  for (const item of picked) {
    const swapped = await judgeFeedback(item, 0, deps, `judge check, score 0, ${item.where}`);
    if (!swapped.agrees) flagged += 1;
    else failures.push(`(e) judge check: ${item.where}'s full-marks feedback shown with a score of 0 was not flagged (${swapped.reason})`);
    const truthful = await judgeFeedback(item, item.points, deps, `judge check, true score, ${item.where}`);
    if (truthful.agrees) clear += 1;
    else failures.push(`(e) judge check: ${item.where}'s feedback shown with its true score (${fmt(item.points)} of ${fmt(item.max)}) was flagged (${truthful.reason})`);
  }
  const none = picked.length === 0 ? "; no graded full-marks answer to check" : "";
  return {
    measures: [
      atLeast(`(e) judge check: a graded full-marks answer's feedback shown with a score of 0 flagged (of up to ${FEEDBACK_CHECK_SIZE})${none}`, flagged, picked.length, 90),
      atLeast(`(e) judge check: the same feedback shown with the score the grader gave not flagged (of up to ${FEEDBACK_CHECK_SIZE})${none}`, clear, picked.length, 90),
    ],
    failures,
  };
}

/** The judge's verdict on every model-graded answer, at its true score. */
export async function feedbackVerdicts(items: FeedbackItem[], deps: PipelineDeps): Promise<{ item: FeedbackItem; verdict: FeedbackVerdict }[]> {
  return mapLimit(items, JUDGE_CONCURRENCY, async (item) => ({ item, verdict: await judgeFeedback(item, item.points, deps, item.where) }));
}

export function feedbackMeasure(verdicts: { verdict: FeedbackVerdict }[]): Measure {
  return atLeast("(e) model-graded answers whose feedback agrees with their score and the rubric (feedback judge)", verdicts.filter((v) => v.verdict.agrees).length, verdicts.length, 95);
}
