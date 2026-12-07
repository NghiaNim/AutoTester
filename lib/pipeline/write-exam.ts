import { z } from "zod";
import { firstNumber, matchOptionLabel, normalizeAnswer, withinTolerance } from "@/lib/grade/objective";
import { fillPrompt, loadPrompt } from "@/lib/prompts/load";
import type { Prompt } from "@/lib/prompts/load";
import { AnswerKeySchema, CorrectAnswerSchema, ExamQuestionSchema, ExamSchema, RubricSchema } from "@/lib/schemas";
import type { AnswerKey, AnswerKeyEntry, Blueprint, BlueprintSlot, Exam, ExamQuestion, MaterialChunk, MaterialSet, QuestionType, StyleProfile } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { seededRandom, shortHash, shuffled } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";
import { NEAR_DUPLICATE, contentWordCount, similarity } from "./similarity";
import type { PipelineDeps } from "./types";

/** A text the new test must not repeat: `text` is the whole question (stem, options, parts), `stem` the stem and part prompts. The writer is shown `stem`. */
export type AvoidText = { text: string; stem: string };

/** The avoid entry for a question of an earlier test, built the same way the draft's own texts are. */
export function avoidFromQuestion(q: Pick<WrittenQuestion, "prompt_md" | "options" | "matching"> & { parts: { prompt_md: string }[] | null }): AvoidText {
  return { text: withParts(q, questionText(q)), stem: withParts(q, q.prompt_md) };
}

/** A block of a past exam, which has no separable stem: compared whole on both paths. */
export const avoidFromBlock = (block: string): AvoidText => ({ text: block, stem: block });

export type WriteContext = {
  style: StyleProfile;
  materials: MaterialSet;
  /** Question texts that the new test must not near-duplicate: earlier versions and the sample tests. */
  avoid: AvoidText[];
  /** Slot number → round (default 1). A round above 1 asks for a fresh question; from round 3 the slot uses the next window of its topic's chunks. */
  rounds?: Record<number, number>;
  /** When true, every slot runs to the end even after one fails (study runs). */
  finishAllSlots?: boolean;
  /** `status` is the failing Result's status: 422 for a draft that kept failing checks, anything else for an infrastructure failure. */
  onSlotFailed?: (number: number, reason: string, status?: number) => void;
};

export type WrittenExam = { exam: Exam; key: AnswerKey; regenerated_questions: number };

const CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
/** Status of slots that stopped early because another slot had already failed. */
const STOPPED = 499;

export const WrittenQuestionSchema = z.object({
  prompt_md: z.string().min(1),
  options: ExamQuestionSchema.shape.options,
  matching: ExamQuestionSchema.shape.matching,
  parts: z.array(z.object({ label: z.string().min(1), prompt_md: z.string().min(1) })).min(2).nullable().default(null),
  answer: CorrectAnswerSchema,
  reference_solution_md: z.string().min(1),
  rubric: RubricSchema.nullable(),
  common_mistakes: z.array(z.string()),
});
export type WrittenQuestion = z.infer<typeof WrittenQuestionSchema>;

export const SolvedQuestionSchema = z.object({
  answer: z.string(),
  other_defensible: z.array(z.string()),
  reasoning: z.string(),
});

export const SolvedMatchingSchema = z.object({ pairs: z.array(z.object({ left: z.string(), right: z.string() })) });

export const SolvedOpenSchema = z.object({ answer_md: z.string() });
export const OpenAgreementSchema = z.object({
  conflicts: z.array(z.object({ part: z.string().nullable(), key_says: z.string(), solver_says: z.string() })),
});

const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set(["multiple_choice", "true_false"]);
const SOLVED_TYPES: ReadonlySet<QuestionType> = new Set(["multiple_choice", "true_false", "numeric", "fill_in"]);
const OPEN_TYPES: ReadonlySet<QuestionType> = new Set(["short_answer", "worked_problem", "essay", "code_reading"]);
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

/** The words of a text, as the evals count them: whitespace-separated tokens with a letter or digit. */
const wordCount = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The texts of the options in a sample question, found by the style's option labels in order (inline or on their own lines). */
function optionTexts(text: string, labels: string[]): string[] {
  const found: { start: number; end: number }[] = [];
  let from = 0;
  for (const label of labels) {
    const l = escapeRegExp(label);
    const marker = new RegExp(`(?<![\\p{L}\\p{N}])(?:\\(${l}\\)|${l}[.)])(?=\\s|$)`, "gu");
    marker.lastIndex = from;
    const m = marker.exec(text);
    if (!m) break;
    found.push({ start: m.index, end: m.index + m[0].length });
    from = m.index + m[0].length;
  }
  if (found.length < 2) return [];
  return found.map((f, i) => text.slice(f.end, found[i + 1]?.start ?? text.length).trim());
}

/** Median, shortest and longest option of the teacher's own choice questions, in words; null when no option can be found. */
export function optionWordRange(style: StyleProfile): { median: number; min: number; max: number } | null {
  const lengths: number[] = [];
  for (const e of style.exemplars) {
    if (!CHOICE_TYPES.has(e.question_type)) continue;
    const labels = style.question_types.find((t) => t.question_type === e.question_type)?.options?.labels;
    if (!labels) continue;
    for (const text of optionTexts(e.text, labels)) lengths.push(wordCount(text));
  }
  if (lengths.length === 0) return null;
  lengths.sort((a, b) => a - b);
  const mid = lengths.length >> 1;
  const median = lengths.length % 2 === 1 ? lengths[mid]! : (lengths[mid - 1]! + lengths[mid]!) / 2;
  return { median, min: lengths[0]!, max: lengths[lengths.length - 1]! };
}

const POINTS_BODY = String.raw`\d+(?:\.\d+)?(?:\s*\+\s*\d+(?:\.\d+)?)*\s*(?:points?|pts?|marks?)\b[:.]?`;
const POINTS_LABELS = [
  String.raw`^\s*(\*{1,3}|_{1,3})\s*[\[(]\s*${POINTS_BODY}\s*[\])]\s*\1\s*[:.]?\s*`,
  String.raw`^\s*[\[(]\s*${POINTS_BODY}\s*[\])]\s*[:.]?\s*`,
  String.raw`^\s*(\*{1,3}|_{1,3})\s*${POINTS_BODY}\s*\1\s*[:.]?\s*`,
  String.raw`^\s*\d+(?:\.\d+)?(?:\s*\+\s*\d+(?:\.\d+)?)*\s*(?:points?|pts?|marks?)\s*:\s*`,
].map((r) => new RegExp(r, "i"));

/** Removes a leading points label such as `*(1 point)*`, `(3+4 points)`, `**2 points**` or `[2 marks]`; the test prints its own. */
export function stripPointsLabel(text: string): string {
  for (const label of POINTS_LABELS) {
    const stripped = text.replace(label, "");
    if (stripped !== text) return stripped.trim().length > 0 ? stripped : text;
  }
  return text;
}

type Accepted = { slot: BlueprintSlot; question: WrittenQuestion; attempts: number; chunkIds: string[] };

/** The text a question is compared on for near-duplicates: its stem, options and matching lists. */
function questionText(q: Pick<WrittenQuestion, "prompt_md" | "options" | "matching">): string {
  const lists = [...(q.options ?? []), ...(q.matching?.left ?? []), ...(q.matching?.right ?? [])];
  return [q.prompt_md, ...lists.map((o) => `${o.label}. ${o.text_md}`)].join("\n");
}

/** A question with parts is its stem plus its parts' prompts: a shared scenario stem alone does not make two questions alike. */
const withParts = (q: { parts: { prompt_md: string }[] | null }, text: string) => [text, ...(q.parts ?? []).map((p) => p.prompt_md)].join("\n");
/** What near-duplicate checks compare: the whole question, and its stem. */
const duplicateText = (q: WrittenQuestion) => withParts(q, questionText(q));
const stemText = (q: WrittenQuestion) => withParts(q, q.prompt_md);

function expectedLabels(style: StyleProfile, type: QuestionType): string[] | null {
  const labels = style.question_types.find((t) => t.question_type === type)?.options?.labels ?? null;
  return labels ?? (type === "true_false" ? ["True", "False"] : null);
}

/** Code's checks on a draft, before the solver sees it. Returns why the draft is rejected, or null. */
function checkDraft(slot: BlueprintSlot, q: WrittenQuestion, style: StyleProfile, compareWith: { label: string; text: string; stem?: string }[]): string | null {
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

  if (slot.parts) {
    const want = slot.parts.map((p) => p.label);
    const got = (q.parts ?? []).map((p) => p.label);
    if (want.map(labelKey).join("|") !== got.map(labelKey).join("|")) return `the question's parts must be labelled ${want.join(", ")} in that order, not ${got.length > 0 ? got.join(", ") : "missing"}`;
  } else if (q.parts && q.parts.length > 0) {
    return "this question has no parts; put the whole question in prompt_md and set parts to null";
  }

  if (ANSWER_KINDS[slot.type].includes("open")) {
    if (q.rubric === null) return "an open question needs a rubric";
    const problem = checkRubricParts(slot, q.rubric);
    if (problem) return problem;
  }

  return nearDuplicate(q, compareWith);
}

/** Part labels are compared ignoring punctuation, case and whitespace: "a", "(a)" and "A)" are the same label. */
const labelKey = (label: string) => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The rubric with each criterion's or step's part named by the slot's own label. */
function withSlotLabels(slot: BlueprintSlot, rubric: WrittenQuestion["rubric"]): WrittenQuestion["rubric"] {
  if (!rubric || !slot.parts) return rubric;
  const fix = <T extends { part: string | null }>(m: T): T => ({ ...m, part: slot.parts!.find((p) => m.part !== null && labelKey(p.label) === labelKey(m.part))?.label ?? m.part });
  return rubric.kind === "criteria" ? { ...rubric, criteria: rubric.criteria.map(fix) } : { ...rubric, steps: rubric.steps.map(fix) };
}

/** Every criterion or step names one of the slot's parts (none without parts), and each part's marks add up to its points. */
function checkRubricParts(slot: BlueprintSlot, rubric: NonNullable<WrittenQuestion["rubric"]>): string | null {
  const marks = rubric.kind === "criteria" ? rubric.criteria : rubric.steps;
  if (!slot.parts) {
    const named = marks.find((m) => m.part !== null);
    return named ? `the question has no parts, but a rubric ${rubric.kind === "criteria" ? "criterion" : "step"} names part ${named.part}; every rubric part must be null` : null;
  }
  const labels = slot.parts.map((p) => p.label);
  const keys = labels.map(labelKey);
  const stray = marks.find((m) => m.part === null || !keys.includes(labelKey(m.part)));
  if (stray) return `a rubric ${rubric.kind === "criteria" ? "criterion" : "step"} names part ${stray.part ?? "null"}, which is not one of ${labels.join(", ")}; each one must name its part`;
  for (const part of slot.parts) {
    const total = marks.filter((m) => m.part !== null && labelKey(m.part) === labelKey(part.label)).reduce((sum, m) => sum + m.points, 0);
    if (Math.abs(total - part.points) > 1e-9) return `the rubric marks for part ${part.label} add up to ${total}, not its ${part.points} points`;
  }
  return null;
}

/** Questions already accepted in this exam also compare on the stem alone, so different options cannot hide the same stem. */
const MIN_STEM_WORDS = 4;

/** The rejection reason names the other text, shortened, so the retry can steer away from it. */
function duplicateReason(other: { label: string; text: string; stem?: string }, score: number): string {
  const shown = (other.stem ?? other.text).replace(/\s+/g, " ").trim();
  const quote = shown.length > 300 ? `${shown.slice(0, 299)}…` : shown;
  return `the question is a near-duplicate of ${other.label} (similarity ${score.toFixed(2)}): ${JSON.stringify(quote)}. Write about a different fact or angle of the topic.`;
}

function nearDuplicate(q: WrittenQuestion, compareWith: { label: string; text: string; stem?: string }[]): string | null {
  const text = duplicateText(q);
  const stem = stemText(q);
  for (const other of compareWith) {
    const score = similarity(text, other.text);
    if (score >= NEAR_DUPLICATE) return duplicateReason(other, score);
    if (other.stem !== undefined && contentWordCount(stem) >= MIN_STEM_WORDS && contentWordCount(other.stem) >= MIN_STEM_WORDS) {
      const stemScore = similarity(stem, other.stem);
      if (stemScore >= NEAR_DUPLICATE) return duplicateReason(other, stemScore);
    }
  }
  return null;
}

/** Whether the solver's answer agrees with the key. Returns why not, or null. */
export function checkAgreement(q: WrittenQuestion, solved: z.infer<typeof SolvedQuestionSchema>): string | null {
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
    if (value === null || !withinTolerance(value, answer)) {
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

/** Whether the solver's pairs are the key's pairs (labels compared as part labels are). Returns the pairs that differ, or null. */
export function checkMatching(q: WrittenQuestion, solved: z.infer<typeof SolvedMatchingSchema>): string | null {
  if (q.answer.kind !== "matching") return null;
  const keyOf = (p: { left: string; right: string }) => `${labelKey(p.left)}→${labelKey(p.right)}`;
  const shown = (pairs: { left: string; right: string }[]) => pairs.map((p) => `${p.left} → ${p.right}`).join(", ");
  const keyPairs = new Set(q.answer.pairs.map(keyOf));
  const solverPairs = new Set(solved.pairs.map(keyOf));
  const solverOnly = solved.pairs.filter((p, i, all) => !keyPairs.has(keyOf(p)) && all.findIndex((o) => keyOf(o) === keyOf(p)) === i);
  const keyOnly = q.answer.pairs.filter((p) => !solverPairs.has(keyOf(p)));
  if (solverOnly.length === 0 && keyOnly.length === 0) return null;
  return `an independent solver matched the lists differently: it paired ${solverOnly.length > 0 ? shown(solverOnly) : "nothing else"}, where the key pairs ${keyOnly.length > 0 ? shown(keyOnly) : "nothing else"}`;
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

function writerSystem(prompt: Prompt, slot: BlueprintSlot, context: WriteContext, target: string | undefined, section: string): string {
  const typeStyle = context.style.question_types.find((t) => t.question_type === slot.type);
  const labels = expectedLabels(context.style, slot.type);
  const topic = context.materials.topics.find((t) => t.id === slot.topic_id)?.name ?? slot.topic_id;
  let options = "none (not a choice question)";
  let optionWords = "none (not a choice question)";
  if (CHOICE_TYPES.has(slot.type)) {
    options = labels ? `${labels.length} options labelled ${labels.join(", ")}` : "the options the teacher's tests use";
    if (target) options += `. The correct answer is option ${target}`;
    const range = optionWordRange(context.style);
    optionWords = range
      ? `about ${Math.max(1, Math.round(range.median))} words each (the teacher's options run ${range.min} to ${range.max} words)`
      : "as long as the options in the style references";
  }
  return fillPrompt(prompt.text, {
    type: slot.type.replace(/_/g, " "),
    points: String(slot.points),
    difficulty: slot.difficulty,
    topic,
    section,
    parts: slot.parts
      ? `write exactly these parts: ${slot.parts.map((p) => `${JSON.stringify(p.label)} ${p.points} points`).join(", ")}; copy each label exactly as quoted; each part's rubric criteria carry its label in \`part\` and add up to its points`
      : "none (the question has no parts)",
    stem_words: typeStyle ? `${typeStyle.stem_words.min} to ${typeStyle.stem_words.max}` : "a typical number of",
    options,
    option_words: optionWords,
    voice_notes: context.style.voice_notes.length > 0 ? context.style.voice_notes.map((n) => `- ${n}`).join("\n") : "- (none recorded)",
  });
}

const CHUNKS_OF = (context: WriteContext, ids: string[]) => ids.map((id) => context.materials.chunks.find((c) => c.id === id)).filter((c): c is MaterialChunk => Boolean(c));

/** The slot's source chunks. From round 3 they are the next window of the topic's chunks (same size, wrapping), one window per round. */
function slotChunkIds(slot: BlueprintSlot, context: WriteContext, round: number): string[] {
  const ids = context.materials.topics.find((t) => t.id === slot.topic_id)?.chunk_ids ?? [];
  const last = slot.chunk_ids.length > 0 ? ids.indexOf(slot.chunk_ids[slot.chunk_ids.length - 1]!) : -1;
  if (round < 3 || last < 0 || slot.chunk_ids.length === 0 || ids.length <= slot.chunk_ids.length) return slot.chunk_ids;
  const size = slot.chunk_ids.length;
  const start = last + 1 + (round - 3) * size;
  return Array.from({ length: size }, (_, i) => ids[(start + i) % ids.length]!);
}

function sourceTag(chunk: MaterialChunk): string {
  const s = chunk.source;
  if (s.kind === "file") return `<source file="${s.file}"${s.page !== null ? ` page="${s.page}"` : ""}${s.slide !== null ? ` slide="${s.slide}"` : ""}>`;
  if (s.kind === "url") return `<source url="${s.url}">`;
  return "<source>";
}
export const sourceBlock = (chunks: MaterialChunk[]) => chunks.map((c) => `${sourceTag(c)}\n${c.text}\n</source>`).join("\n\n");

function writerUser(slot: BlueprintSlot, chunkIds: string[], round: number, context: WriteContext, general: boolean, rejection: { attempt: number; reason: string } | null): string {
  const chunks = CHUNKS_OF(context, chunkIds);
  const sameType = context.style.exemplars.filter((e) => e.question_type === slot.type);
  const exemplars = sameType.length > 0 ? sameType : context.style.exemplars;
  const parts = [
    general || chunks.length === 0
      ? "There is no source material: write from standard knowledge of the topic, at the level of the style references."
      : `Source material for this question:\n\n${sourceBlock(chunks)}`,
  ];
  if (round > 1) parts.push(`Round ${round}: earlier rounds already produced questions on this material. Write a fresh question that tests a different point from the earlier ones.`);
  if (exemplars.length > 0) parts.push(`Style references from the teacher's past tests (style reference — never copy):\n\n${exemplars.map((e) => `<reference>\n${e.text}\n</reference>`).join("\n\n")}`);
  if (context.avoid.length > 0) parts.push(`Texts to avoid (do not repeat or closely paraphrase):\n\n${context.avoid.map((a) => `<avoid>\n${a.stem}\n</avoid>`).join("\n\n")}`);
  if (rejection) parts.push(`This is attempt ${rejection.attempt} of ${MAX_ATTEMPTS}. The previous draft was rejected because ${rejection.reason}. Write a new question that fixes this.`);
  return parts.join("\n\n");
}

function solverUser(slot: BlueprintSlot, chunkIds: string[], q: WrittenQuestion, context: WriteContext): string {
  const chunks = CHUNKS_OF(context, chunkIds);
  const material = chunks.length > 0 ? `Source material:\n\n${sourceBlock(chunks)}\n\n` : "";
  return `${material}Question (${slot.type.replace(/_/g, " ")}):\n\n${questionText(q)}${partsText(slot, q)}`;
}

/** A matching question for its solver: the stem and both labelled lists, never the key. */
function matchingSolverUser(chunkIds: string[], q: WrittenQuestion, context: WriteContext): string {
  const chunks = CHUNKS_OF(context, chunkIds);
  const material = chunks.length > 0 ? `Source material:\n\n${sourceBlock(chunks)}\n\n` : "";
  const list = (items: { label: string; text_md: string }[]) => items.map((o) => `${o.label}. ${o.text_md}`).join("\n");
  return `${material}Question (matching):\n\n${q.prompt_md}\n\nLeft list:\n${list(q.matching?.left ?? [])}\n\nRight list:\n${list(q.matching?.right ?? [])}`;
}

/** The parts of an open question, with the slot's labels and points. */
function partsText(slot: BlueprintSlot, q: WrittenQuestion): string {
  if (!slot.parts || !q.parts) return "";
  return "\n\n" + q.parts.map((p, i) => `${p.label} (${slot.parts![i]!.points} points) ${p.prompt_md}`).join("\n\n");
}

function judgeUser(slot: BlueprintSlot, q: WrittenQuestion, solved: string): string {
  return `Question (${slot.type.replace(/_/g, " ")}):\n\n${questionText(q)}${partsText(slot, q)}\n\n<reference_solution>\n${q.reference_solution_md}\n</reference_solution>\n\n<solver_answer>\n${solved}\n</solver_answer>`;
}

function conflictReason(conflicts: z.infer<typeof OpenAgreementSchema>["conflicts"]): string {
  const shown = conflicts.slice(0, 2).map((c) => `${c.part ?? "answer"}: key says ${c.key_says}; solver says ${c.solver_says}`);
  return `an independent solver disagreed with the reference solution — ${shown.join("; ")}`;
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
  const [writePrompt, solvePrompt, matchingPrompt, openPrompt, judgePrompt] = await Promise.all([
    loadPrompt("write-question", 3),
    loadPrompt("solve-question"),
    loadPrompt("solve-matching"),
    loadPrompt("solve-open"),
    loadPrompt("compare-open"),
  ]);
  const targets = keyTargets(blueprint, context.style);
  const fixed = [
    ...context.avoid.map((a, i) => ({ label: `text to avoid ${i + 1}`, text: a.text, stem: a.stem })),
    ...context.style.exemplars.map((e, i) => ({ label: `style reference ${i + 1}`, text: e.text })),
  ];
  let failed = false;
  const finishAll = context.finishAllSlots === true;
  const fail = <T,>(slot: BlueprintSlot, reason: string, status: number, legacy: string): Result<T> => {
    if (!finishAll) failed = true;
    context.onSlotFailed?.(slot.number, reason, status);
    return err(finishAll ? `question ${slot.number}: ${reason}` : legacy, status);
  };

  /** Drafts and verifies the slot from attempt `first` up to the retry cap. Near-duplicates are looked for in `compareWith` only. */
  const attempts = async (slot: BlueprintSlot, first: number, rejected: { attempt: number; reason: string } | null, compareWith: { label: string; text: string; stem?: string }[]): Promise<Result<Accepted>> => {
    let rejection = rejected;
    const round = context.rounds?.[slot.number] ?? 1;
    const chunkIds = slotChunkIds(slot, context, round);
    const section = blueprint.sections.find((x) => x.id === slot.section_id)?.title ?? slot.section_id;
    for (let attempt = first; attempt <= MAX_ATTEMPTS; attempt++) {
      if (failed) return err("stopped because another question failed", STOPPED);
      const written = await deps.llm.structured({
        role: "write",
        model: deps.models.write.model,
        temperature: deps.models.write.temperature,
        system: writerSystem(writePrompt, slot, context, targets.get(slot.number), section),
        user: [{ type: "text", text: writerUser(slot, chunkIds, round, context, blueprint.general_knowledge, rejection) }],
        schema: WrittenQuestionSchema,
        schema_name: "written_question",
        prompt_version: writePrompt.version,
      });
      if (written.error !== null) {
        const reason = `the writer call failed: ${written.error}`;
        return fail(slot, reason, written.status, `question ${slot.number}: ${reason}`);
      }
      const draft = written.data.value;
      const q: WrittenQuestion = { ...draft, prompt_md: stripPointsLabel(draft.prompt_md), parts: draft.parts?.map((p) => ({ ...p, prompt_md: stripPointsLabel(p.prompt_md) })) ?? null };

      let reason = checkDraft(slot, q, context.style, compareWith);
      if (reason === null && SOLVED_TYPES.has(slot.type)) {
        const solved = await deps.llm.structured({
          role: "solve",
          model: deps.models.solve.model,
          temperature: deps.models.solve.temperature,
          system: solvePrompt.text,
          user: [{ type: "text", text: solverUser(slot, chunkIds, q, context) }],
          schema: SolvedQuestionSchema,
          schema_name: "solved_question",
          prompt_version: solvePrompt.version,
        });
        if (solved.error !== null) {
          const why = `the solver call failed: ${solved.error}`;
          return fail(slot, why, solved.status, `question ${slot.number}: ${why}`);
        }
        reason = checkAgreement(q, solved.data.value);
      }
      if (reason === null && slot.type === "matching") {
        const solved = await deps.llm.structured({
          role: "solve",
          model: deps.models.solve.model,
          temperature: deps.models.solve.temperature,
          system: matchingPrompt.text,
          user: [{ type: "text", text: matchingSolverUser(chunkIds, q, context) }],
          schema: SolvedMatchingSchema,
          schema_name: "solved_matching",
          prompt_version: matchingPrompt.version,
        });
        if (solved.error !== null) {
          const why = `the solver call failed: ${solved.error}`;
          return fail(slot, why, solved.status, `question ${slot.number}: ${why}`);
        }
        reason = checkMatching(q, solved.data.value);
      }
      if (reason === null && OPEN_TYPES.has(slot.type)) {
        const solved = await deps.llm.structured({
          role: "solve",
          model: deps.models.solve.model,
          temperature: deps.models.solve.temperature,
          system: openPrompt.text,
          user: [{ type: "text", text: solverUser(slot, chunkIds, q, context) }],
          schema: SolvedOpenSchema,
          schema_name: "solved_open",
          prompt_version: openPrompt.version,
        });
        if (solved.error !== null) {
          const why = `the solver call failed: ${solved.error}`;
          return fail(slot, why, solved.status, `question ${slot.number}: ${why}`);
        }
        const judged = await deps.llm.structured({
          role: "judge",
          model: deps.models.judge.model,
          temperature: deps.models.judge.temperature,
          system: judgePrompt.text,
          user: [{ type: "text", text: judgeUser(slot, q, solved.data.value.answer_md) }],
          schema: OpenAgreementSchema,
          schema_name: "open_agreement",
          prompt_version: judgePrompt.version,
        });
        if (judged.error !== null) {
          const why = `the judge call failed: ${judged.error}`;
          return fail(slot, why, judged.status, `question ${slot.number}: ${why}`);
        }
        if (judged.data.value.conflicts.length > 0) reason = conflictReason(judged.data.value.conflicts);
      }
      if (reason === null) return ok({ slot, question: q, attempts: attempt, chunkIds });
      rejection = { attempt: attempt + 1, reason };
    }
    return fail(slot, rejection!.reason, 422, `question ${slot.number} failed verification ${MAX_ATTEMPTS} times: ${rejection!.reason}`);
  };

  // Which of two near-duplicates is rewritten, and so every retry prompt, must not depend on which reply came back first,
  // or a rerun sends requests the call cache has never seen. So every slot first drafts and verifies in parallel against
  // the fixed texts only; then, in slot order, each question is compared with the accepted lower-numbered ones and a
  // near-duplicate is rewritten right there. The lower-numbered question always stays.
  const drafted = await mapLimit(blueprint.slots, CONCURRENCY, (slot) => attempts(slot, 1, null, fixed));
  const acceptedTexts: { label: string; text: string; stem: string }[] = [];
  const results: Result<Accepted>[] = [];
  for (const draft of drafted) {
    let result = draft;
    if (result.error === null && !failed) {
      const { slot, question, attempts: used } = result.data;
      const reason = nearDuplicate(question, acceptedTexts);
      if (reason !== null) result = await attempts(slot, used + 1, { attempt: used + 1, reason }, [...fixed, ...acceptedTexts]);
    }
    if (result.error === null) {
      const { slot, question } = result.data;
      acceptedTexts.push({ label: `question ${slot.number} of this test`, text: duplicateText(question), stem: stemText(question) });
    }
    results.push(result);
  }

  const failures = results.filter((r) => r.error !== null);
  if (failures.length > 0 && finishAll) {
    const all = failures.filter((r) => r.status !== STOPPED);
    return err(all.map((r) => r.error!).join("; "), all.some((r) => r.status === 422) ? 422 : all[0]!.status!);
  }
  if (failures.length > 0) {
    const first = failures.find((r) => r.status !== STOPPED) ?? failures[0]!;
    return err(first.error!, first.status!);
  }
  const accepted = results.map((r) => r.data!);

  const questions: ExamQuestion[] = accepted.map(({ slot, question, chunkIds }) => ({
    number: slot.number,
    section_id: slot.section_id,
    type: slot.type,
    prompt_md: question.prompt_md,
    options: CHOICE_TYPES.has(slot.type) ? question.options : null,
    matching: slot.type === "matching" ? question.matching : null,
    parts: slot.parts ? slot.parts.map((p, i) => ({ label: p.label, prompt_md: question.parts![i]!.prompt_md, points: p.points })) : null,
    points: slot.points,
    answer_space: context.style.question_types.find((t) => t.question_type === slot.type)!.answer_space,
    topic_id: slot.topic_id,
    source_chunk_ids: chunkIds,
  }));
  const id = "ex-" + shortHash(`${blueprint.id}\n${questions.map((q) => questionText(q)).join("\n")}`);
  const exam = ExamSchema.safeParse({
    schema_version: 1,
    id,
    title: `${context.style.name} — Practice test, version ${blueprint.version}`,
    version: blueprint.version,
    general_knowledge: blueprint.general_knowledge,
    time_limit_minutes: blueprint.time_limit_minutes,
    general_instructions: context.style.general_instructions,
    total_points: questions.reduce((sum, q) => sum + q.points, 0),
    sections: blueprint.sections,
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
      rubric: withSlotLabels(slot, question.rubric),
      common_mistakes: question.common_mistakes,
    })),
  });
  if (!key.success) return err(`writeExam assembled an invalid answer key: ${z.prettifyError(key.error)}`, 500);

  return ok({ exam: exam.data, key: key.data, regenerated_questions: accepted.filter((a) => a.attempts > 1).length });
}

/** An exam-set question with its key entry, in the shape the writer checks a draft in. */
export function toWritten(q: ExamQuestion, entry: AnswerKeyEntry): WrittenQuestion {
  return {
    prompt_md: q.prompt_md,
    options: q.options,
    matching: q.matching,
    parts: q.parts?.map((p) => ({ label: p.label, prompt_md: p.prompt_md })) ?? null,
    answer: entry.answer,
    reference_solution_md: entry.reference_solution_md,
    rubric: entry.rubric,
    common_mistakes: entry.common_mistakes,
  };
}
