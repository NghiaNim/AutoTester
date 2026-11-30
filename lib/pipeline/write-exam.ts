import { z } from "zod";
import { firstNumber, matchOptionLabel, normalizeAnswer } from "@/lib/grade/objective";
import { fillPrompt, loadPrompt } from "@/lib/prompts/load";
import type { Prompt } from "@/lib/prompts/load";
import { AnswerKeySchema, CorrectAnswerSchema, ExamQuestionSchema, ExamSchema, RubricSchema } from "@/lib/schemas";
import type { AnswerKey, Blueprint, BlueprintSlot, Exam, ExamQuestion, MaterialSet, QuestionType, StyleProfile } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { seededRandom, shortHash, shuffled } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";
import { NEAR_DUPLICATE, similarity } from "./similarity";
import type { PipelineDeps } from "./types";

export type WriteContext = {
  style: StyleProfile;
  materials: MaterialSet;
  /** Question texts that the new test must not near-duplicate: earlier versions and the sample tests. */
  avoid: string[];
};

export type WrittenExam = { exam: Exam; key: AnswerKey; regenerated_questions: number };

const CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
/** Status of slots that stopped early because another slot had already failed. */
const STOPPED = 499;

const WrittenQuestionSchema = z.object({
  prompt_md: z.string().min(1),
  options: ExamQuestionSchema.shape.options,
  matching: ExamQuestionSchema.shape.matching,
  answer: CorrectAnswerSchema,
  reference_solution_md: z.string().min(1),
  rubric: RubricSchema.nullable(),
  common_mistakes: z.array(z.string()),
});
type WrittenQuestion = z.infer<typeof WrittenQuestionSchema>;

const SolvedQuestionSchema = z.object({
  answer: z.string(),
  other_defensible: z.array(z.string()),
  reasoning: z.string(),
});

const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set(["multiple_choice", "true_false"]);
const SOLVED_TYPES: ReadonlySet<QuestionType> = new Set(["multiple_choice", "true_false", "numeric", "fill_in"]);
const ANSWER_KINDS: Record<QuestionType, readonly string[]> = {
  multiple_choice: ["option"],
  true_false: ["option"],
  numeric: ["numeric"],
  fill_in: ["accepted", "numeric"],
  matching: ["matching"],
  short_answer: ["open"],
  worked_problem: ["open"],
  essay: ["open"],
  code_reading: ["open"],
};

type Accepted = { slot: BlueprintSlot; question: WrittenQuestion; attempts: number };

/** The text a question is compared on for near-duplicates: its stem, options and matching lists. */
function questionText(q: Pick<WrittenQuestion, "prompt_md" | "options" | "matching">): string {
  const lists = [...(q.options ?? []), ...(q.matching?.left ?? []), ...(q.matching?.right ?? [])];
  return [q.prompt_md, ...lists.map((o) => `${o.label}. ${o.text_md}`)].join("\n");
}

function expectedLabels(style: StyleProfile, type: QuestionType): string[] | null {
  const labels = style.question_types.find((t) => t.question_type === type)?.options?.labels ?? null;
  return labels ?? (type === "true_false" ? ["True", "False"] : null);
}

/** Code's checks on a draft, before the solver sees it. Returns why the draft is rejected, or null. */
function checkDraft(slot: BlueprintSlot, q: WrittenQuestion, style: StyleProfile, compareWith: { label: string; text: string }[]): string | null {
  if (!ANSWER_KINDS[slot.type].includes(q.answer.kind)) return `a ${slot.type} question needs an answer of kind ${ANSWER_KINDS[slot.type].join(" or ")}, not ${q.answer.kind}`;

  if (CHOICE_TYPES.has(slot.type)) {
    if (!q.options || q.options.length < 2) return "a choice question needs its options";
    const labels = q.options.map((o) => o.label);
    const expected = expectedLabels(style, slot.type);
    if (expected && labels.join("|") !== expected.join("|")) return `the option labels must be ${expected.join(", ")} in that order, not ${labels.join(", ")}`;
    if (new Set(labels).size !== labels.length) return "two options share a label";
    const texts = q.options.map((o) => o.text_md.replace(/\s+/g, " ").trim().toLowerCase());
    if (new Set(texts).size !== texts.length) return "two options have the same text";
    if (q.answer.kind === "option" && !labels.includes(q.answer.label)) return `the key names option ${q.answer.label}, which is not one of ${labels.join(", ")}`;
  }

  if (slot.type === "matching") {
    if (!q.matching) return "a matching question needs its two lists";
    if (q.answer.kind === "matching") {
      const left = new Set(q.matching.left.map((o) => o.label));
      const right = new Set(q.matching.right.map((o) => o.label));
      if (!q.answer.pairs.every((p) => left.has(p.left) && right.has(p.right))) return "the key pairs labels that are not in the matching lists";
    }
  }

  if (ANSWER_KINDS[slot.type].includes("open") && q.rubric === null) return "an open question needs a rubric";

  return nearDuplicate(q, compareWith);
}

function nearDuplicate(q: WrittenQuestion, compareWith: { label: string; text: string }[]): string | null {
  const text = questionText(q);
  for (const other of compareWith) {
    const score = similarity(text, other.text);
    if (score >= NEAR_DUPLICATE) return `the question is a near-duplicate of ${other.label} (similarity ${score.toFixed(2)})`;
  }
  return null;
}

/** Whether the solver's answer agrees with the key. Returns why not, or null. */
function checkAgreement(q: WrittenQuestion, solved: z.infer<typeof SolvedQuestionSchema>): string | null {
  const answer = q.answer;
  if (answer.kind === "option") {
    const labels = (q.options ?? []).map((o) => o.label);
    const chosen = matchOptionLabel(solved.answer, labels);
    if (chosen !== answer.label) return `an independent solver chose ${JSON.stringify(solved.answer)}, but the key says ${answer.label}`;
    const others = solved.other_defensible.map((o) => matchOptionLabel(o, labels)).filter((l) => l !== null && l !== answer.label);
    if (others.length > 0) return `an independent solver found other defensible options: ${others.join(", ")}`;
    return null;
  }
  if (answer.kind === "numeric") {
    const value = firstNumber(solved.answer);
    if (value === null || Math.abs(value - answer.value) > answer.tolerance + 1e-9 * Math.max(1, Math.abs(answer.value))) {
      return `an independent solver got ${JSON.stringify(solved.answer)}, but the key says ${answer.value} ± ${answer.tolerance}`;
    }
    return null;
  }
  if (answer.kind === "accepted") {
    const given = normalizeAnswer(solved.answer, answer.case_sensitive);
    if (!answer.answers.some((a) => normalizeAnswer(a, answer.case_sensitive) === given)) {
      return `an independent solver answered ${JSON.stringify(solved.answer)}, which is not an accepted answer`;
    }
    return null;
  }
  return null;
}

/** Spreads the correct option evenly over the labels of each choice type, in a seeded order. */
function keyTargets(blueprint: Blueprint, style: StyleProfile): Map<number, string> {
  const targets = new Map<number, string>();
  for (const type of CHOICE_TYPES) {
    const labels = expectedLabels(style, type);
    const slots = blueprint.slots.filter((s) => s.type === type);
    if (!labels || slots.length === 0) continue;
    const spread = shuffled(slots.map((_, i) => labels[i % labels.length]!), seededRandom(`${blueprint.id}:key:${type}`));
    slots.forEach((s, i) => targets.set(s.number, spread[i]!));
  }
  return targets;
}

function writerSystem(prompt: Prompt, slot: BlueprintSlot, context: WriteContext, target: string | undefined): string {
  const typeStyle = context.style.question_types.find((t) => t.question_type === slot.type);
  const labels = expectedLabels(context.style, slot.type);
  const topic = context.materials.topics.find((t) => t.id === slot.topic_id)?.name ?? slot.topic_id;
  let options = "none (not a choice question)";
  if (CHOICE_TYPES.has(slot.type)) {
    options = labels ? `${labels.length} options labelled ${labels.join(", ")}` : "the options the teacher's tests use";
    if (target) options += `. The correct answer is option ${target}`;
  }
  return fillPrompt(prompt.text, {
    type: slot.type.replace(/_/g, " "),
    points: String(slot.points),
    difficulty: slot.difficulty,
    topic,
    stem_words: typeStyle ? `${typeStyle.stem_words.min} to ${typeStyle.stem_words.max}` : "a typical number of",
    options,
    voice_notes: context.style.voice_notes.length > 0 ? context.style.voice_notes.map((n) => `- ${n}`).join("\n") : "- (none recorded)",
  });
}

function writerUser(slot: BlueprintSlot, context: WriteContext, general: boolean, rejection: { attempt: number; reason: string } | null): string {
  const chunks = slot.chunk_ids.map((id) => context.materials.chunks.find((c) => c.id === id)?.text).filter((t): t is string => Boolean(t));
  const sameType = context.style.exemplars.filter((e) => e.question_type === slot.type);
  const exemplars = sameType.length > 0 ? sameType : context.style.exemplars;
  const parts = [
    general || chunks.length === 0
      ? "There is no source material: write from standard knowledge of the topic, at the level of the style references."
      : `Source material for this question:\n\n${chunks.map((t) => `<source>\n${t}\n</source>`).join("\n\n")}`,
  ];
  if (exemplars.length > 0) parts.push(`Style references from the teacher's past tests (style reference — never copy):\n\n${exemplars.map((e) => `<reference>\n${e.text}\n</reference>`).join("\n\n")}`);
  if (context.avoid.length > 0) parts.push(`Texts to avoid (do not repeat or closely paraphrase):\n\n${context.avoid.map((t) => `<avoid>\n${t}\n</avoid>`).join("\n\n")}`);
  if (rejection) parts.push(`This is attempt ${rejection.attempt} of ${MAX_ATTEMPTS}. The previous draft was rejected because ${rejection.reason}. Write a new question that fixes this.`);
  return parts.join("\n\n");
}

function solverUser(slot: BlueprintSlot, q: WrittenQuestion, context: WriteContext): string {
  const chunks = slot.chunk_ids.map((id) => context.materials.chunks.find((c) => c.id === id)?.text).filter((t): t is string => Boolean(t));
  const material = chunks.length > 0 ? `Source material:\n\n${chunks.map((t) => `<source>\n${t}\n</source>`).join("\n\n")}\n\n` : "";
  return `${material}Question (${slot.type.replace(/_/g, " ")}):\n\n${questionText(q)}`;
}

/**
 * Writes each slot's question, checks it in code, has an independent solver answer it without the key,
 * and regenerates on any failure up to the retry cap. Structure and totals are assembled in code.
 */
export async function writeExam(blueprint: Blueprint, context: WriteContext, deps: PipelineDeps): Promise<Result<WrittenExam>> {
  for (const slot of blueprint.slots) {
    if (!context.style.question_types.some((t) => t.question_type === slot.type)) {
      return err(`question ${slot.number} is ${slot.type}, which the style does not describe`, 400);
    }
  }
  const [writePrompt, solvePrompt] = await Promise.all([loadPrompt("write-question"), loadPrompt("solve-question")]);
  const targets = keyTargets(blueprint, context.style);
  const fixed = [
    ...context.avoid.map((text, i) => ({ label: `text to avoid ${i + 1}`, text })),
    ...context.style.exemplars.map((e, i) => ({ label: `style reference ${i + 1}`, text: e.text })),
  ];
  const acceptedTexts: { label: string; text: string }[] = [];
  let failed = false;

  const results = await mapLimit(blueprint.slots, CONCURRENCY, async (slot): Promise<Result<Accepted>> => {
    let rejection: { attempt: number; reason: string } | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (failed) return err("stopped because another question failed", STOPPED);
      const written = await deps.llm.structured({
        role: "write",
        model: deps.models.write.model,
        temperature: deps.models.write.temperature,
        system: writerSystem(writePrompt, slot, context, targets.get(slot.number)),
        user: [{ type: "text", text: writerUser(slot, context, blueprint.general_knowledge, rejection) }],
        schema: WrittenQuestionSchema,
        schema_name: "written_question",
        prompt_version: writePrompt.version,
      });
      if (written.error !== null) {
        failed = true;
        return err(`question ${slot.number}: the writer call failed: ${written.error}`, written.status);
      }
      const q = written.data.value;

      let reason = checkDraft(slot, q, context.style, [...fixed, ...acceptedTexts]);
      if (reason === null && SOLVED_TYPES.has(slot.type)) {
        const solved = await deps.llm.structured({
          role: "solve",
          model: deps.models.solve.model,
          temperature: deps.models.solve.temperature,
          system: solvePrompt.text,
          user: [{ type: "text", text: solverUser(slot, q, context) }],
          schema: SolvedQuestionSchema,
          schema_name: "solved_question",
          prompt_version: solvePrompt.version,
        });
        if (solved.error !== null) {
          failed = true;
          return err(`question ${slot.number}: the solver call failed: ${solved.error}`, solved.status);
        }
        reason = checkAgreement(q, solved.data.value);
      }
      // Accepted questions of this exam are compared at acceptance time, so a near-duplicate written in parallel is still caught.
      if (reason === null) reason = nearDuplicate(q, acceptedTexts);
      if (reason === null) {
        acceptedTexts.push({ label: `question ${slot.number} of this test`, text: questionText(q) });
        return ok({ slot, question: q, attempts: attempt });
      }
      rejection = { attempt: attempt + 1, reason };
    }
    failed = true;
    return err(`question ${slot.number} failed verification ${MAX_ATTEMPTS} times: ${rejection!.reason}`, 422);
  });

  const failures = results.filter((r) => r.error !== null);
  if (failures.length > 0) {
    const first = failures.find((r) => r.status !== STOPPED) ?? failures[0]!;
    return err(first.error!, first.status!);
  }
  const accepted = results.map((r) => r.data!);

  const usedSections = new Set(blueprint.slots.map((s) => s.section_id));
  const questions: ExamQuestion[] = accepted.map(({ slot, question }) => ({
    number: slot.number,
    section_id: slot.section_id,
    type: slot.type,
    prompt_md: question.prompt_md,
    options: CHOICE_TYPES.has(slot.type) ? question.options : null,
    matching: slot.type === "matching" ? question.matching : null,
    points: slot.points,
    answer_space: context.style.question_types.find((t) => t.question_type === slot.type)!.answer_space,
    topic_id: slot.topic_id,
    source_chunk_ids: slot.chunk_ids,
  }));
  const id = "ex-" + shortHash(`${blueprint.id}\n${questions.map((q) => questionText(q)).join("\n")}`);
  const exam = ExamSchema.safeParse({
    schema_version: 1,
    id,
    title: `${context.style.name} — Practice test, version ${blueprint.version}`,
    version: blueprint.version,
    general_knowledge: blueprint.general_knowledge,
    time_limit_minutes: blueprint.time_limit_minutes,
    total_points: questions.reduce((sum, q) => sum + q.points, 0),
    sections: context.style.sections.filter((s) => usedSections.has(s.id)).map(({ id, title, instructions }) => ({ id, title, instructions })),
    questions,
  });
  if (!exam.success) return err(`writeExam assembled an invalid exam: ${z.prettifyError(exam.error)}`, 500);

  const key = AnswerKeySchema.safeParse({
    schema_version: 1,
    exam_id: id,
    entries: accepted.map(({ slot, question }) => ({
      number: slot.number,
      answer: question.answer,
      reference_solution_md: question.reference_solution_md,
      rubric: question.rubric,
      common_mistakes: question.common_mistakes,
    })),
  });
  if (!key.success) return err(`writeExam assembled an invalid answer key: ${z.prettifyError(key.error)}`, 500);

  return ok({ exam: exam.data, key: key.data, regenerated_questions: accepted.filter((a) => a.attempts > 1).length });
}
