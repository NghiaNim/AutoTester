import { DifficultySchema } from "@/lib/schemas";
import type { Blueprint, BlueprintSlot, Difficulty, MaterialSet, StyleProfile } from "@/lib/schemas";
import { seededRandom, shortHash, shuffled } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";

export type PlanOptions = {
  version: number;
  seed: string;
  /** Scale the test to this many questions instead of the style's own count. */
  question_count?: number;
  time_limit_minutes?: number;
};

const DIFFICULTIES = DifficultySchema.options;

/** Most source chunks offered to the writer for one question. */
const MAX_SLOT_CHUNKS = 8;

/**
 * Splits `total` into whole numbers proportional to `weights` (largest remainder method).
 * Ties in the remainder go to the earlier entry.
 */
export function apportion(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const quotas = weights.map((w) => (total * w) / sum);
  const counts = quotas.map((q) => Math.floor(q + 1e-9));
  const order = quotas.map((q, i) => ({ i, rest: q - counts[i]! })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0, left = total - counts.reduce((a, b) => a + b, 0); k < left; k++) counts[order[k % order.length]!.i]! += 1;
  return counts;
}

function sectionCounts(style: StyleProfile, questionCount: number | undefined): Result<number[]> {
  const counts = style.sections.map((s) => s.count);
  if (questionCount === undefined) return ok(counts);
  if (!Number.isInteger(questionCount) || questionCount < 1) return err(`The question count must be a whole number of at least 1, got ${questionCount}`, 400);
  if (questionCount < counts.length) {
    return err(`This style has ${counts.length} sections, so the test needs at least ${counts.length} questions (one per section)`, 400);
  }
  const scaled = apportion(questionCount, counts);
  // Every section keeps at least one question, taken from the largest section.
  for (let i = 0; i < scaled.length; i++) {
    while (scaled[i] === 0) {
      const largest = scaled.indexOf(Math.max(...scaled));
      scaled[largest]! -= 1;
      scaled[i] = 1;
    }
  }
  return ok(scaled);
}

/**
 * Lays out the test in code: section counts, types, points and order from the style; topics spread by weight
 * and difficulty by the style's mix, each shuffled by a seed so a new version differs but is repeatable.
 */
export function planExam(style: StyleProfile, materials: MaterialSet, options: PlanOptions): Result<Blueprint> {
  const counts = sectionCounts(style, options.question_count);
  if (counts.error !== null) return counts;

  const structure = style.sections.flatMap((section, s) =>
    Array.from({ length: counts.data[s]! }, (_, k) => ({
      section_id: section.id,
      type: section.question_type,
      points: section.points_per_question[k % section.points_per_question.length]!,
    })),
  );
  const slotCount = structure.length;

  const grounded = !materials.topic_list_only;
  const topics = materials.topics.filter((t) => !t.excluded && t.weight > 0 && (!grounded || t.chunk_ids.length > 0));
  if (topics.length === 0) return err("There are no usable topics in the materials: every topic is excluded, has no weight or has no content", 422);

  if (grounded) {
    const distinct = new Set(topics.flatMap((t) => t.chunk_ids)).size;
    if (distinct * 2 < slotCount) {
      return err(
        `The materials are too thin for a ${slotCount}-question test (${distinct} sections of content). Add materials, or make the test at most ${2 * distinct} questions.`,
        422,
      );
    }
  }

  const topicCounts = apportion(slotCount, topics.map((t) => t.weight));
  const topicSequence = shuffled(
    topics.flatMap((t, i) => Array<string>(topicCounts[i]!).fill(t.id)),
    seededRandom(`${options.seed}:${options.version}`),
  );
  const difficultyCounts = apportion(slotCount, DIFFICULTIES.map((d) => style.difficulty_mix[d]));
  const difficultySequence = shuffled(
    DIFFICULTIES.flatMap((d, i) => Array<Difficulty>(difficultyCounts[i]!).fill(d)),
    seededRandom(`${options.seed}:d:${options.version}`),
  );

  // Each question of a topic is offered the next window of its chunks, so the writer sees all of them across the test.
  const used = new Map<string, number>();
  const chunksFor = (topicId: string): string[] => {
    if (!grounded) return [];
    const ids = topics.find((t) => t.id === topicId)!.chunk_ids;
    const k = used.get(topicId) ?? 0;
    used.set(topicId, k + 1);
    if (ids.length <= MAX_SLOT_CHUNKS) return [...ids];
    const start = (k * MAX_SLOT_CHUNKS) % ids.length;
    return Array.from({ length: MAX_SLOT_CHUNKS }, (_, j) => ids[(start + j) % ids.length]!);
  };

  const slots: BlueprintSlot[] = structure.map((s, i) => ({
    number: i + 1,
    ...s,
    difficulty: difficultySequence[i]!,
    topic_id: topicSequence[i]!,
    chunk_ids: chunksFor(topicSequence[i]!),
  }));

  const time_limit_minutes = options.time_limit_minutes ?? style.time_limit.minutes;
  return ok({
    schema_version: 1,
    id:
      "bp-" +
      shortHash({ style: style.name, materials: materials.id, version: options.version, seed: options.seed, question_count: options.question_count ?? null, time_limit_minutes }),
    style_name: style.name,
    material_set_id: materials.id,
    version: options.version,
    general_knowledge: !grounded,
    time_limit_minutes,
    slots,
  });
}
