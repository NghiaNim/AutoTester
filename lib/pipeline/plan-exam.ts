import { DifficultySchema, formatPoints, typeRuns } from "@/lib/schemas";
import type { Blueprint, BlueprintSlot, Difficulty, MaterialSet, MaterialTopic, QuestionType, StyleProfile, StyleSection, StyleSlot } from "@/lib/schemas";
import { wordCount } from "@/lib/extract/chunk";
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

type Run = { type: QuestionType; slots: StyleSlot[] };

/** A section's slots cut into consecutive runs of one type. */
function runsOf(section: StyleSection): Run[] {
  const runs: Run[] = [];
  let at = 0;
  for (const run of typeRuns(section)) {
    runs.push({ type: run.type, slots: section.questions.slice(at, at + run.count) });
    at += run.count;
  }
  return runs;
}

/** Gives every entry at least one, taking each extra from the largest entry. */
function atLeastOne(counts: number[]): number[] {
  const out = [...counts];
  for (let i = 0; i < out.length; i++) {
    while (out[i] === 0) {
      out[out.indexOf(Math.max(...out))]! -= 1;
      out[i] = 1;
    }
  }
  return out;
}

/** The planned slots of each section, in order: the style's own, or scaled to `questionCount` with each type run kept. */
function sectionSlots(style: StyleProfile, questionCount: number | undefined): Result<StyleSlot[][]> {
  if (questionCount === undefined) return ok(style.sections.map((s) => s.questions));
  if (!Number.isInteger(questionCount) || questionCount < 1) return err(`The question count must be a whole number of at least 1, got ${questionCount}`, 400);
  if (questionCount < style.sections.length) {
    return err(`This style has ${style.sections.length} sections, so the test needs at least ${style.sections.length} questions (one per section)`, 400);
  }
  const totals = atLeastOne(apportion(questionCount, style.sections.map((s) => s.questions.length)));
  const planned: StyleSlot[][] = [];
  for (const [i, section] of style.sections.entries()) {
    const runs = runsOf(section);
    if (totals[i]! < runs.length) {
      return err(`Section ${section.id} mixes ${runs.length} kinds of question, so it needs at least ${runs.length} questions, but a ${questionCount}-question test leaves it ${totals[i]}`, 400);
    }
    const counts = atLeastOne(apportion(totals[i]!, runs.map((r) => r.slots.length)));
    planned.push(runs.flatMap((run, r) => Array.from({ length: counts[r]! }, (_, k) => run.slots[k % run.slots.length]!)));
  }
  return ok(planned);
}

type Group = { name: string; topics: MaterialTopic[]; weight: number };
const weightOf = (topics: MaterialTopic[]) => topics.reduce((sum, t) => sum + t.weight, 0);

/** Cuts `weights` into `parts` consecutive groups so that the heaviest group is as light as possible (earliest cut on ties). */
function partition(weights: number[], parts: number): number[][] {
  const n = weights.length;
  const prefix = [0];
  for (const w of weights) prefix.push(prefix[prefix.length - 1]! + w);
  const best = Array.from({ length: parts + 1 }, () => Array<number>(n + 1).fill(Infinity));
  const cut = Array.from({ length: parts + 1 }, () => Array<number>(n + 1).fill(0));
  best[0]![0] = 0;
  for (let j = 1; j <= parts; j++) {
    for (let i = j; i <= n; i++) {
      for (let k = j - 1; k < i; k++) {
        const cost = Math.max(best[j - 1]![k]!, prefix[i]! - prefix[k]!);
        if (cost < best[j]![i]! - 1e-12) {
          best[j]![i] = cost;
          cut[j]![i] = k;
        }
      }
    }
  }
  const groups: number[][] = [];
  for (let j = parts, i = n; j >= 1; j--) {
    const k = cut[j]![i]!;
    groups.unshift(Array.from({ length: i - k }, (_, x) => k + x));
    i = k;
  }
  return groups;
}

/** Splits a group's topics into two consecutive halves of as even a weight as possible. */
function splitGroup(group: Group): [Group, Group] {
  const total = group.weight;
  let at = 1;
  let gap = Infinity;
  for (let k = 1, run = 0; k < group.topics.length; k++) {
    run += group.topics[k - 1]!.weight;
    const g = Math.abs(total - 2 * run);
    if (g < gap - 1e-12) {
      gap = g;
      at = k;
    }
  }
  const make = (topics: MaterialTopic[]): Group => ({ name: topics.map((t) => t.name).join(" & "), topics, weight: weightOf(topics) });
  return [make(group.topics.slice(0, at)), make(group.topics.slice(at))];
}

/** One group of topics for each of `sections` topic sections, built from the units the topics belong to. */
function groupsForSections(topics: MaterialTopic[], sections: number): Group[] {
  const units: Group[] = [];
  for (const t of topics) {
    const last = units[units.length - 1];
    if (last && last.topics[0]!.unit === t.unit) {
      last.topics.push(t);
      last.weight += t.weight;
    } else units.push({ name: t.unit, topics: [t], weight: t.weight });
  }
  if (units.length === sections) return units;
  if (units.length > sections) {
    return partition(units.map((u) => u.weight), sections).map((idx) => {
      const members = idx.map((i) => units[i]!);
      return { name: members.map((u) => u.name).join(" & "), topics: members.flatMap((u) => u.topics), weight: members.reduce((sum, u) => sum + u.weight, 0) };
    });
  }
  let groups: Group[] = units.map((u) => ({ name: u.topics.map((t) => t.name).join(" & "), topics: u.topics, weight: u.weight }));
  while (groups.length < sections) {
    const heaviest = groups.reduce((best, g, i) => (g.weight > groups[best]!.weight + 1e-12 ? i : best), 0);
    if (groups[heaviest]!.topics.length < 2) break;
    groups = [...groups.slice(0, heaviest), ...splitGroup(groups[heaviest]!), ...groups.slice(heaviest + 1)];
  }
  return Array.from({ length: sections }, (_, i) => groups[i % groups.length]!);
}

/** The least content, in words, each question needs; the same for a web page, a deck or a PDF. */
export const MIN_WORDS_PER_QUESTION = 12;

/**
 * Lays out the test in code: sections, slot types, points and parts from the style; topic sections take one group of
 * units each, format sections draw on every topic; topics spread by weight and difficulty by the style's mix,
 * each shuffled by a seed so a new version differs but is repeatable.
 */
export function planExam(style: StyleProfile, materials: MaterialSet, options: PlanOptions): Result<Blueprint> {
  const planned = sectionSlots(style, options.question_count);
  if (planned.error !== null) return planned;
  const slotCount = planned.data.reduce((n, q) => n + q.length, 0);

  const grounded = !materials.topic_list_only;
  const topics = materials.topics.filter((t) => !t.excluded && t.weight > 0 && (!grounded || t.chunk_ids.length > 0));
  if (topics.length === 0) return err("There are no usable topics in the materials: every topic is excluded, has no weight or has no content", 422);

  if (grounded) {
    const used = new Set(topics.flatMap((t) => t.chunk_ids));
    const words = materials.chunks.filter((c) => used.has(c.id)).reduce((n, c) => n + wordCount(c.text), 0);
    if (words < MIN_WORDS_PER_QUESTION * slotCount) {
      return err(
        `The materials are too thin for a ${slotCount}-question test (${words} words of content; at least ${MIN_WORDS_PER_QUESTION} per question). Add materials, or make the test at most ${Math.floor(words / MIN_WORDS_PER_QUESTION)} questions.`,
        422,
      );
    }
  }

  const topicSections = style.sections.filter((sec) => sec.basis === "topic");
  const groups = topicSections.length > 0 ? groupsForSections(topics, topicSections.length) : [];
  const sequences = style.sections.map((section, i) => {
    const group = section.basis === "topic" ? groups[topicSections.indexOf(section)]! : null;
    const pool = group ? group.topics : topics;
    const perTopic = apportion(planned.data[i]!.length, pool.map((t) => t.weight));
    return shuffled(
      pool.flatMap((t, k) => Array<string>(perTopic[k]!).fill(t.id)),
      seededRandom(`${options.seed}:${options.version}:${section.id}`),
    );
  });
  const titles = style.sections.map((section, i) => {
    const group = section.basis === "topic" ? groups[topicSections.indexOf(section)]! : null;
    const points = planned.data[i]!.reduce((sum, q) => sum + q.points, 0);
    // A format section has no group of its own; a {topic} in its title names its first question's topic.
    const topic = group ? group.name : (topics.find((t) => t.id === sequences[i]![0])?.name ?? "");
    return section.title_template.replaceAll("{topic}", topic).replaceAll("{points}", formatPoints(points));
  });
  const difficultyCounts = apportion(slotCount, DIFFICULTIES.map((d) => style.difficulty_mix[d]));
  const difficultySequence = shuffled(
    DIFFICULTIES.flatMap((d, i) => Array<Difficulty>(difficultyCounts[i]!).fill(d)),
    seededRandom(`${options.seed}:d:${options.version}`),
  );

  // Each question of a topic is offered the next window of its chunks, so the writer sees all of them across the test;
  // version v starts where version v - 1 stopped, so successive mocks walk on through each topic (version 1 starts at 0).
  const slotsPerTopic = new Map<string, number>();
  for (const id of sequences.flat()) slotsPerTopic.set(id, (slotsPerTopic.get(id) ?? 0) + 1);
  const used = new Map<string, number>();
  const chunksFor = (topicId: string): string[] => {
    if (!grounded) return [];
    const ids = topics.find((t) => t.id === topicId)!.chunk_ids;
    const k = used.get(topicId) ?? 0;
    used.set(topicId, k + 1);
    if (ids.length <= MAX_SLOT_CHUNKS) return [...ids];
    const window = (options.version - 1) * slotsPerTopic.get(topicId)! + k;
    const start = (((window * MAX_SLOT_CHUNKS) % ids.length) + ids.length) % ids.length;
    return Array.from({ length: MAX_SLOT_CHUNKS }, (_, j) => ids[(start + j) % ids.length]!);
  };

  let number = 0;
  const slots: BlueprintSlot[] = style.sections.flatMap((section, i) =>
    planned.data[i]!.map((q, k): BlueprintSlot => {
      const topicId = sequences[i]![k]!;
      number += 1;
      return {
        number,
        section_id: section.id,
        type: q.type,
        points: q.points,
        parts: q.parts === null ? null : q.parts.map((p) => ({ ...p })),
        difficulty: difficultySequence[number - 1]!,
        topic_id: topicId,
        chunk_ids: chunksFor(topicId),
      };
    }),
  );
  const sections = style.sections.map((section, i) => ({ id: section.id, title: titles[i]!, instructions: section.instructions }));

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
    sections,
    slots,
  });
}
