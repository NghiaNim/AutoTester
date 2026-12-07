// Stages are imported one by one: the pipeline index also loads the print renderer, which the web bundle cannot load.
import { gradeAttempt } from "@/lib/pipeline/grade-attempt";
import { planExam } from "@/lib/pipeline/plan-exam";
import type { PipelineDeps } from "@/lib/pipeline/types";
import { writeExam } from "@/lib/pipeline/write-exam";
import type { AvoidText, WrittenExam } from "@/lib/pipeline/write-exam";
import { renderMarkdownForWeb as renderMarkdown } from "@/lib/render/markdown";
import { ReadingSetSchema } from "@/lib/schemas";
import type { AnswerKey, Blueprint, Exam, ExamQuestion, GradeReport, MaterialSet, QuestionType, Reading, ReadingSet, StyleProfile } from "@/lib/schemas";
import { shortHash } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";
import { chunkPositions, slideOf } from "./outline";
import type { OutlineSlide } from "./outline";
import { QUIZ_SIZES, quizStyle } from "./quiz-style";
import { narrowMaterials } from "./select";

/** Question number (as a string) → the option label chosen, or the text typed. */
export type QuizAnswers = Record<string, string>;
export type PlannedQuiz = { style: StyleProfile; materials: MaterialSet; blueprint: Blueprint };

export type QuizView = {
  id: string;
  title: string;
  general_knowledge: boolean;
  total_points: number;
  questions: {
    number: number;
    type: QuestionType;
    points: number;
    prompt_html: string;
    options: { label: string; text_html: string }[] | null;
    parts: { label: string; prompt_html: string; points: number }[] | null;
    sources: OutlineSlide[];
  }[];
};

export type ResultView = {
  total_points: number;
  max_points: number;
  questions: {
    number: number;
    type: QuestionType;
    points: number;
    max_points: number;
    your_answer: string | null;
    correct: boolean;
    feedback: string;
    criteria: { name: string; points_earned: number; points_possible: number; reasoning: string }[];
    correct_answer: string | null;
    solution_html: string;
    sources: OutlineSlide[];
  }[];
};

const CHOICE: ReadonlySet<QuestionType> = new Set(["multiple_choice", "true_false"]);

/** Lays out a quiz on the chosen slides: the built-in quiz style planned in code over the narrowed materials. */
export function planQuiz(set: MaterialSet, chunkIds: string[], opts: { size: number; version: number }): Result<PlannedQuiz> {
  if (!(QUIZ_SIZES as readonly number[]).includes(opts.size)) return err(`A quiz has ${QUIZ_SIZES.join(", ")} questions, not ${opts.size}`, 400);
  const materials = narrowMaterials(set, chunkIds);
  if (materials.error !== null) return materials;
  const style = quizStyle(opts.size);
  const seed = shortHash([...new Set(chunkIds)].sort());
  const blueprint = planExam(style, materials.data, { version: opts.version, seed });
  if (blueprint.error !== null) {
    if (blueprint.status !== 422 || !/too thin/.test(blueprint.error)) return blueprint;
    // planExam suggests any shorter length; a quiz offers only QUIZ_SIZES, so name a fix the learner can pick.
    const slides = materials.data.chunks.length;
    const fits = QUIZ_SIZES.filter((n) => n < opts.size && !planExam(quizStyle(n), materials.data, { version: opts.version, seed }).error);
    const smaller = fits.length > 0 ? `, or make a ${fits[fits.length - 1]}-question quiz` : "";
    return err(`${slides === 1 ? "This slide has" : `These ${slides} slides have`} too little text for a ${opts.size}-question quiz: choose more slides (a whole topic works well)${smaller}.`, 422);
  }
  return ok({ style, materials: materials.data, blueprint: blueprint.data });
}

/** Writes and verifies every question with the exam writer: code checks, an independent solver, near-duplicate checks. */
export function writeQuiz(planned: PlannedQuiz, avoid: AvoidText[], deps: PipelineDeps): Promise<Result<WrittenExam>> {
  return writeExam(planned.blueprint, { style: planned.style, materials: planned.materials, avoid }, deps);
}

function sourcesOf(q: ExamQuestion, set: MaterialSet, position: Map<string, number>): OutlineSlide[] {
  const chunks = new Map(set.chunks.map((c) => [c.id, c]));
  return q.source_chunk_ids.flatMap((id) => {
    const chunk = chunks.get(id);
    return chunk ? [slideOf(chunk, position)] : [];
  });
}

/** What the browser may see before submission. Built from the Exam alone: it takes no answer key. */
export function quizView(exam: Exam, set: MaterialSet): QuizView {
  const position = chunkPositions(set);
  return {
    id: exam.id,
    title: exam.title,
    general_knowledge: exam.general_knowledge,
    total_points: exam.total_points,
    questions: exam.questions.map((q) => ({
      number: q.number,
      type: q.type,
      points: q.points,
      prompt_html: renderMarkdown(q.prompt_md),
      options: q.options?.map((o) => ({ label: o.label, text_html: renderMarkdown(o.text_md, true) })) ?? null,
      parts: q.parts?.map((p) => ({ label: p.label, prompt_html: renderMarkdown(p.prompt_md), points: p.points })) ?? null,
      sources: sourcesOf(q, set, position),
    })),
  };
}

/** Typed answers as readings: certain (confidence 1), a choice must name one of the question's options. */
export function answersToReadings(exam: Exam, answers: QuizAnswers): Result<ReadingSet> {
  const readings: Reading[] = [];
  for (const q of exam.questions) {
    const given = (answers[String(q.number)] ?? "").trim();
    if (!given) {
      readings.push({ number: q.number, state: "blank", transcription: null, selected_option: null, confidence: 1, page: null });
      continue;
    }
    if (CHOICE.has(q.type)) {
      const labels = (q.options ?? []).map((o) => o.label);
      if (!labels.includes(given)) return err(`Question ${q.number}: choose one of ${labels.join(", ")}`, 400);
      readings.push({ number: q.number, state: "answered", transcription: null, selected_option: given, confidence: 1, page: null });
    } else {
      readings.push({ number: q.number, state: "answered", transcription: given, selected_option: null, confidence: 1, page: null });
    }
  }
  const parsed = ReadingSetSchema.safeParse({ schema_version: 1, exam_id: exam.id, page_report: { expected_pages: 1, missing: [], duplicate: [], foreign: [] }, readings });
  if (!parsed.success) return err(`The answers could not be read: ${parsed.error.message}`, 400);
  return ok(parsed.data);
}

/** Grades typed answers: choices in code, short answers against their rubric. Totals are computed in code. */
export async function gradeQuiz(exam: Exam, key: AnswerKey, answers: QuizAnswers, deps: PipelineDeps, attemptId: string): Promise<Result<GradeReport>> {
  const readings = answersToReadings(exam, answers);
  if (readings.error !== null) return readings;
  return gradeAttempt({ attempt_id: attemptId, exam, key, readings: readings.data, pages: [], time_used_minutes: null, minutes_late: 0 }, deps);
}

function correctAnswer(q: ExamQuestion, answer: AnswerKey["entries"][number]["answer"]): string | null {
  switch (answer.kind) {
    case "option": {
      const text = q.options?.find((o) => o.label === answer.label)?.text_md;
      return text && text.trim() !== answer.label ? `${answer.label}. ${text}` : answer.label;
    }
    case "accepted":
      return answer.answers[0]!;
    case "numeric":
      return `${answer.value}${answer.unit ? ` ${answer.unit}` : ""}`;
    case "matching":
      return answer.pairs.map((p) => `${p.left} → ${p.right}`).join(", ");
    default:
      return null;
  }
}

/** Code's feedback on a choice speaks of what was read from paper; on screen the learner chose it. */
function feedbackFor(q: ExamQuestion, answer: AnswerKey["entries"][number]["answer"] | undefined, given: string, graded: string): string {
  if (!CHOICE.has(q.type) || answer?.kind !== "option") return graded;
  if (!given) return "Not answered.";
  return given === answer.label ? "Correct." : `You chose ${given}; the correct answer is ${answer.label}.`;
}

/** The graded quiz for the browser, after submission: your answers, the right ones, explanations and the slides to revisit. */
export function resultView(exam: Exam, key: AnswerKey, answers: QuizAnswers, report: GradeReport, set: MaterialSet): ResultView {
  const position = chunkPositions(set);
  return {
    total_points: report.total_points,
    max_points: report.max_points,
    questions: exam.questions.map((q) => {
      const grade = report.questions.find((g) => g.number === q.number);
      const entry = key.entries.find((e) => e.number === q.number);
      const given = (answers[String(q.number)] ?? "").trim();
      const points = grade?.points ?? 0;
      return {
        number: q.number,
        type: q.type,
        points,
        max_points: q.points,
        your_answer: given || null,
        correct: Math.abs(points - q.points) < 1e-9,
        feedback: feedbackFor(q, entry?.answer, given, grade?.feedback ?? ""),
        criteria: (grade?.criteria ?? []).map((c) => ({ name: c.criterion_name, points_earned: c.points_earned, points_possible: c.points_possible, reasoning: c.reasoning })),
        correct_answer: entry ? correctAnswer(q, entry.answer) : null,
        solution_html: renderMarkdown(entry?.reference_solution_md ?? grade?.correct_solution_md ?? ""),
        sources: sourcesOf(q, set, position),
      };
    }),
  };
}
