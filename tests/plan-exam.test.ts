import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { planExam } from "@/lib/pipeline";
import { BlueprintSchema, StyleProfileSchema } from "@/lib/schemas";
import type { MaterialSet, StyleProfile } from "@/lib/schemas";

const style: StyleProfile = StyleProfileSchema.parse({
  schema_version: 2,
  name: "Unit test",
  general_instructions: "",
  time_limit: { minutes: 50, provenance: "stated" },
  total_points: { value: 30, provenance: "stated" },
  sections: [
    { id: "s1", basis: "format", title_template: "Part A", instructions: "", questions: Array.from({ length: 20 }, () => ({ type: "multiple_choice", points: 1, parts: null })) },
    { id: "s2", basis: "format", title_template: "Part B", instructions: "", questions: [{ type: "short_answer", points: 5, parts: null }, { type: "short_answer", points: 5, parts: null }] },
  ],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 5, max: 30 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 6 }, show_work: false },
  ],
  difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
  voice_notes: [],
  exemplars: [],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "after_stem", part_points: "none" },
  not_reproduced: [],
  disagreements: [],
  source_samples: ["a.docx"],
});

/** `label` followed by plain words, `words` in all. */
const filler = (label: string, words: number) => [label, ...Array.from({ length: Math.max(0, words - label.split(/\s+/).length) }, () => "word")].join(" ");

function materials(chunkCount: number, topics: { weight: number; excluded?: boolean; chunks?: number[] }[]): MaterialSet {
  const chunks = Array.from({ length: chunkCount }, (_, i) => ({ id: `c-${i}`, text: filler(`chunk ${i}`, 30), source: { kind: "topic_list" as const } }));
  return {
    schema_version: 1,
    id: `ms-${chunkCount}`,
    chunks,
    topics: topics.map((t, i) => ({
      id: `t${i + 1}`,
      name: `Topic ${i + 1}`,
      weight: t.weight,
      chunk_ids: (t.chunks ?? chunks.map((_, j) => j).filter((j) => j % topics.length === i)).map((j) => `c-${j}`),
      excluded: t.excluded ?? false,
      unit: "Materials",
    })),
    topic_list_only: false,
  };
}

const rich = materials(40, [{ weight: 3 }, { weight: 1 }]);
const options = { version: 1, seed: "seed-a" };

describe("planExam", () => {
  it("sets slots, sections, types and points from the style in code", () => {
    const bp = BlueprintSchema.parse(planExam(style, rich, options).data);
    expect(bp.slots.map((s) => s.number)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    expect(bp.slots.slice(0, 20).every((s) => s.section_id === "s1" && s.type === "multiple_choice" && s.points === 1)).toBe(true);
    expect(bp.slots.slice(20).every((s) => s.section_id === "s2" && s.type === "short_answer" && s.points === 5)).toBe(true);
    expect(bp.time_limit_minutes).toBe(50);
    expect(bp.general_knowledge).toBe(false);
    expect(bp.material_set_id).toBe("ms-40");
    expect(bp.style_name).toBe("Unit test");
  });

  it("spreads topics by weight with largest remainders, ties to the earlier topic", () => {
    const bp = planExam(style, rich, options).data!;
    const count = (id: string) => bp.slots.filter((s) => s.topic_id === id).length;
    expect([count("t1"), count("t2")]).toEqual([17, 5]);
  });

  it("spreads difficulty by the style's mix", () => {
    const bp = planExam(style, rich, options).data!;
    const count = (d: string) => bp.slots.filter((s) => s.difficulty === d).length;
    // 22 × (0.5, 0.3, 0.2) = 11, 6.6, 4.4 → 11, 7, 4
    expect([count("recall"), count("apply"), count("analyze")]).toEqual([11, 7, 4]);
  });

  it("is repeatable for the same seed and version and varies with the version", () => {
    const a = planExam(style, rich, options).data!;
    const b = planExam(style, rich, options).data!;
    const v2 = planExam(style, rich, { ...options, version: 2 }).data!;
    expect(b).toEqual(a);
    expect(v2.slots.map((s) => s.topic_id)).not.toEqual(a.slots.map((s) => s.topic_id));
    expect(v2.id).not.toBe(a.id);
  });

  it("grounds each slot in at most 8 of its topic's chunks and rotates through them", () => {
    const bp = planExam(style, rich, options).data!;
    const topicChunks = new Map(rich.topics.map((t) => [t.id, new Set(t.chunk_ids)]));
    for (const slot of bp.slots) {
      expect(slot.chunk_ids.length).toBeGreaterThan(0);
      expect(slot.chunk_ids.length).toBeLessThanOrEqual(8);
      expect(slot.chunk_ids.every((id) => topicChunks.get(slot.topic_id)!.has(id))).toBe(true);
    }
    // Topic 1 has 20 chunks; across its 17 slots every one of them is offered to the writer.
    const offered = new Set(bp.slots.filter((s) => s.topic_id === "t1").flatMap((s) => s.chunk_ids));
    expect(offered.size).toBe(20);
  });

  it("version 1 keeps the windows it always had (recorded before windows rotated with the version)", () => {
    const bp = planExam(style, rich, options).data!;
    expect(bp.slots.map((s) => `${s.topic_id}:${s.chunk_ids[0]}`)).toEqual([
      "t1:c-0", "t1:c-16", "t1:c-32", "t2:c-1", "t1:c-8", "t2:c-17", "t1:c-24", "t2:c-33", "t1:c-0", "t1:c-16", "t2:c-9",
      "t1:c-32", "t1:c-8", "t2:c-25", "t1:c-24", "t1:c-0", "t1:c-16", "t1:c-32", "t1:c-8", "t1:c-24", "t1:c-0", "t1:c-16",
    ]);
    expect(createHash("sha256").update(JSON.stringify(bp)).digest("hex")).toBe("21edeeb59d1e8762cd8591b6170a19492700490c1ad82eeba02e7757a021c7db");
  });

  it("later versions walk on through a topic's chunks instead of reusing version 1's", () => {
    const big = materials(100, [{ weight: 1 }]);
    const offered = (versions: number[]) =>
      new Set(versions.flatMap((version) => planExam(style, big, { ...options, version, question_count: 3 }).data!.slots.flatMap((s) => s.chunk_ids)));
    // 3 slots of 8 chunks each: version 1 offers 24 of the topic's 100 chunks.
    expect(offered([1]).size).toBe(24);
    expect(offered([1, 2]).size).toBeGreaterThan(offered([1]).size);
    expect(offered([1, 2]).size).toBe(48);
  });

  it("with enough versions every chunk of a topic is offered", () => {
    const big = materials(100, [{ weight: 1 }]);
    const all = new Set([1, 2, 3, 4, 5].flatMap((version) => planExam(style, big, { ...options, version, question_count: 3 }).data!.slots.flatMap((s) => s.chunk_ids)));
    expect(all.size).toBe(100);
  });

  it("scales the sections to a requested question count", () => {
    const bp = planExam(style, rich, { ...options, question_count: 11 }).data!;
    expect(bp.slots.filter((s) => s.type === "multiple_choice")).toHaveLength(10);
    expect(bp.slots.filter((s) => s.type === "short_answer")).toHaveLength(1);
    expect(bp.slots.map((s) => s.number)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
    expect(planExam(style, rich, options).data!.id).not.toBe(bp.id);
  });

  it("keeps at least one question in every section when scaling down", () => {
    const bp = planExam(style, rich, { ...options, question_count: 3 }).data!;
    expect(bp.slots.map((s) => s.section_id)).toEqual(["s1", "s1", "s2"]);
    expect(planExam(style, rich, { ...options, question_count: 1 })).toMatchObject({ status: 400 });
  });

  it("repeats a section's points pattern when it grows", () => {
    const mixed = StyleProfileSchema.parse({ ...style, sections: [{ ...style.sections[1]!, questions: [{ type: "short_answer", points: 4, parts: null }, { type: "short_answer", points: 6, parts: null }] }], question_types: [style.question_types[1]!] });
    const bp = planExam(mixed, rich, { ...options, question_count: 5 }).data!;
    expect(bp.slots.map((s) => s.points)).toEqual([4, 6, 4, 6, 4]);
  });

  it("gives no slots to excluded or zero-weight topics", () => {
    const set = materials(40, [{ weight: 1 }, { weight: 5, excluded: true }, { weight: 0 }]);
    const bp = planExam(style, set, options).data!;
    expect(new Set(bp.slots.map((s) => s.topic_id))).toEqual(new Set(["t1"]));
  });

  it("fails clearly when no usable topic remains", () => {
    const set = materials(40, [{ weight: 1, excluded: true }, { weight: 0 }]);
    const result = planExam(style, set, options);
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toMatch(/no usable topics/);
  });

  it("refuses materials too thin for the test and offers a count it can support", () => {
    const thin = materials(5, [{ weight: 1 }]);
    const result = planExam(style, thin, options);
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toContain("150 words of content; at least 12 per question");
    expect(result.error).toContain("at most 12 questions");
  });

  it("plans a 20-question test from a 9-chunk, 311-word deck", () => {
    const words = [35, 35, 35, 35, 35, 35, 35, 35, 31];
    const chunks = words.map((n, i) => ({ id: `c-${i}`, text: filler(`slide ${i}`, n), source: { kind: "topic_list" as const } }));
    const deck: MaterialSet = {
      schema_version: 1,
      id: "ms-deck",
      chunks,
      topics: [{ id: "t1", name: "Deck", weight: 1, chunk_ids: chunks.map((c) => c.id), excluded: false, unit: "Materials" }],
      topic_list_only: false,
    };
    const twenty = StyleProfileSchema.parse({ ...style, sections: [style.sections[0]] });
    const result = planExam(twenty, deck, options);
    expect(result.error).toBeNull();
    expect(result.data!.slots).toHaveLength(20);
  });

  it("refuses a 40-question test from 60 words", () => {
    const set = materials(2, [{ weight: 1 }]);
    set.chunks[0]!.text = filler("a", 30);
    set.chunks[1]!.text = filler("b", 30);
    const forty = StyleProfileSchema.parse({
      ...style,
      sections: [{ ...style.sections[0]!, questions: Array.from({ length: 40 }, () => ({ type: "multiple_choice", points: 1, parts: null })) }],
    });
    const result = planExam(forty, set, options);
    expect(result).toMatchObject({ status: 422 });
    expect(result.error).toContain("60 words of content");
    expect(result.error).toContain("at most 5 questions");
  });

  it("topic-list-only materials are not word-counted", () => {
    const list: MaterialSet = {
      schema_version: 1,
      id: "ms-list2",
      chunks: [],
      topics: [{ id: "t1", name: "Hot spots", weight: 1, chunk_ids: [], excluded: false, unit: "Materials" }],
      topic_list_only: true,
    };
    expect(planExam(style, list, options).error).toBeNull();
  });

  it("plans from a topic list as general knowledge", () => {
    const list: MaterialSet = {
      schema_version: 1,
      id: "ms-list",
      chunks: [],
      topics: [
        { id: "t1", name: "Hot spots", weight: 1, chunk_ids: [], excluded: false, unit: "Materials" },
        { id: "t2", name: "Transform boundaries", weight: 1, chunk_ids: [], excluded: false, unit: "Materials" },
      ],
      topic_list_only: true,
    };
    const bp = BlueprintSchema.parse(planExam(style, list, { ...options, time_limit_minutes: 30 }).data);
    expect(bp.general_knowledge).toBe(true);
    expect(bp.time_limit_minutes).toBe(30);
    expect(bp.slots.every((s) => s.chunk_ids.length === 0)).toBe(true);
  });
});

// ---- Study MVP, task 1: planner v2 (sections of slots, units, parts) ----

type SlotSpec = { type: "multiple_choice" | "short_answer"; points: number; parts?: { label: string; points: number }[] | null };
type SectionSpec = { id: string; basis: "topic" | "format"; title_template: string; questions: SlotSpec[] };

const mc = (points = 1, count = 1): SlotSpec[] => Array.from({ length: count }, () => ({ type: "multiple_choice", points }));
const sa = (points = 5, count = 1): SlotSpec[] => Array.from({ length: count }, () => ({ type: "short_answer", points }));

function styleV2(sections: SectionSpec[]): StyleProfile {
  return StyleProfileSchema.parse({
    schema_version: 2,
    name: "Planner v2",
    time_limit: { minutes: 50, provenance: "stated" },
    total_points: { value: 1, provenance: "stated" },
    general_instructions: "",
    sections: sections.map((s) => ({
      ...s,
      instructions: `Instructions for ${s.id}`,
      questions: s.questions.map((q) => ({ parts: null, ...q })),
    })),
    question_types: [
      { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
      { question_type: "short_answer", stem_words: { min: 5, max: 30 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 6 }, show_work: false },
    ],
    difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
    voice_notes: [],
    exemplars: [],
    layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "after_stem", part_points: "with_parts" },
    not_reproduced: [],
    disagreements: [],
    source_samples: ["a.docx"],
  });
}

type TopicSpec = { id: string; name?: string; weight: number; excluded?: boolean };
/** Topics in unit order; every topic owns 10 chunks of its own, so the materials are never thin. */
function unitMaterials(units: { name: string; topics: TopicSpec[] }[]): MaterialSet {
  const topics = units.flatMap((u) =>
    u.topics.map((t) => ({
      id: t.id,
      name: t.name ?? `Topic ${t.id}`,
      weight: t.weight,
      chunk_ids: Array.from({ length: 10 }, (_, k) => `${t.id}-c${k}`),
      excluded: t.excluded ?? false,
      unit: u.name,
    })),
  );
  return {
    schema_version: 1,
    id: "ms-units",
    chunks: topics.flatMap((t) => t.chunk_ids.map((id) => ({ id, text: filler(`text ${id}`, 30), source: { kind: "topic_list" as const } }))),
    topics,
    topic_list_only: false,
  };
}

const flat = unitMaterials([{ name: "U", topics: [{ id: "t1", weight: 1 }, { id: "t2", weight: 1 }] }]);
const topicsOf = (bp: { slots: { section_id: string; topic_id: string }[] }, section: string) =>
  new Set(bp.slots.filter((s) => s.section_id === section).map((s) => s.topic_id));

describe("planExam v2", () => {
  it("mirrors every slot's type, points and parts in order", () => {
    const parts = [{ label: "(i)", points: 3 }, { label: "(ii)", points: 4 }];
    const s = styleV2([
      { id: "s1", basis: "format", title_template: "Part A", questions: [...mc(1), ...mc(2), { type: "short_answer", points: 7, parts }] },
      { id: "s2", basis: "format", title_template: "Part B", questions: [...mc(1, 2)] },
    ]);
    const result = planExam(s, flat, options);
    expect(result.error).toBeNull();
    const bp = BlueprintSchema.parse(result.data);
    expect(bp.slots.map((x) => [x.number, x.section_id, x.type, x.points, x.parts])).toEqual([
      [1, "s1", "multiple_choice", 1, null],
      [2, "s1", "multiple_choice", 2, null],
      [3, "s1", "short_answer", 7, parts],
      [4, "s2", "multiple_choice", 1, null],
      [5, "s2", "multiple_choice", 1, null],
    ]);
    expect(bp.sections.map((x) => x.id)).toEqual(["s1", "s2"]);
    expect(bp.sections.map((x) => x.instructions)).toEqual(["Instructions for s1", "Instructions for s2"]);
  });

  it("assigns one unit per topic section when the counts match", () => {
    const set = unitMaterials([
      { name: "A", topics: [{ id: "a1", weight: 1 }, { id: "a2", weight: 1 }] },
      { name: "B", topics: [{ id: "b1", weight: 1 }] },
    ]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "I. {topic} ({points} points)", questions: mc(1, 10) },
      { id: "s2", basis: "topic", title_template: "II. {topic} ({points} points)", questions: mc(1, 2) },
    ]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    expect([...topicsOf(bp, "s1")].every((t) => ["a1", "a2"].includes(t))).toBe(true);
    expect(topicsOf(bp, "s1").size).toBe(2);
    expect([...topicsOf(bp, "s2")]).toEqual(["b1"]);
    expect(bp.sections.map((x) => x.title)).toEqual(["I. A (10 points)", "II. B (2 points)"]);
  });

  it("merges adjacent units when there are more units than sections", () => {
    const set = unitMaterials([
      { name: "u1", topics: [{ id: "t1", weight: 0.5 }] },
      { name: "u2", topics: [{ id: "t2", weight: 0.1 }] },
      { name: "u3", topics: [{ id: "t3", weight: 0.1 }] },
      { name: "u4", topics: [{ id: "t4", weight: 0.3 }] },
    ]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "{topic}", questions: mc(1, 4) },
      { id: "s2", basis: "topic", title_template: "{topic}", questions: mc(1, 6) },
    ]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    expect(topicsOf(bp, "s1")).toEqual(new Set(["t1"]));
    expect(topicsOf(bp, "s2")).toEqual(new Set(["t2", "t3", "t4"]));
    expect(bp.sections.map((x) => x.title)).toEqual(["u1", "u2 & u3 & u4"]);
  });

  it("splits the heaviest unit when there are fewer units than sections", () => {
    const set = unitMaterials([
      { name: "Big", topics: [{ id: "p1", name: "Alpha", weight: 0.35 }, { id: "p2", name: "Beta", weight: 0.35 }] },
      { name: "Small", topics: [{ id: "q1", name: "Gamma", weight: 0.3 }] },
    ]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "{topic}", questions: mc(1, 3) },
      { id: "s2", basis: "topic", title_template: "{topic}", questions: mc(1, 3) },
      { id: "s3", basis: "topic", title_template: "{topic}", questions: mc(1, 3) },
    ]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    expect(topicsOf(bp, "s1")).toEqual(new Set(["p1"]));
    expect(topicsOf(bp, "s2")).toEqual(new Set(["p2"]));
    expect(topicsOf(bp, "s3")).toEqual(new Set(["q1"]));
    expect(bp.sections.map((x) => x.title)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("assigns groups cyclically when a lone topic cannot be split further", () => {
    const set = unitMaterials([{ name: "Only", topics: [{ id: "t1", name: "Solo", weight: 1 }] }]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "{topic}", questions: mc(1, 2) },
      { id: "s2", basis: "topic", title_template: "{topic}", questions: mc(1, 2) },
    ]);
    const result = planExam(s, set, options);
    expect(result.error).toBeNull();
    const bp = BlueprintSchema.parse(result.data);
    expect(topicsOf(bp, "s1")).toEqual(new Set(["t1"]));
    expect(topicsOf(bp, "s2")).toEqual(new Set(["t1"]));
    expect(bp.sections.map((x) => x.title)).toEqual(["Solo", "Solo"]);
  });

  it("format sections draw from every usable topic and keep their literal title", () => {
    const set = unitMaterials([
      { name: "A", topics: [{ id: "a1", weight: 1 }, { id: "a2", weight: 1 }, { id: "a3", weight: 1, excluded: true }] },
      { name: "B", topics: [{ id: "b1", weight: 1 }] },
    ]);
    const s = styleV2([{ id: "s1", basis: "format", title_template: "Part A. Short questions", questions: mc(1, 6) }]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    expect(topicsOf(bp, "s1")).toEqual(new Set(["a1", "a2", "b1"]));
    expect(bp.sections[0]!.title).toBe("Part A. Short questions");
  });

  it("a format section's {topic} placeholder is filled with its first question's topic, never printed", () => {
    const set = unitMaterials([
      { name: "A", topics: [{ id: "a1", name: "Supply curves", weight: 1 }, { id: "a2", name: "Demand shocks", weight: 1 }] },
      { name: "B", topics: [{ id: "b1", name: "Price floors", weight: 1 }] },
    ]);
    const s = styleV2([{ id: "s1", basis: "format", title_template: "Part 1: {topic} ({points} points)", questions: mc(1, 6) }]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    const first = set.topics.find((t) => t.id === bp.slots[0]!.topic_id)!.name;
    expect(bp.sections[0]!.title).not.toContain("{topic}");
    expect(bp.sections[0]!.title).toBe(`Part 1: ${first} (6 points)`);
  });

  it("scaling to N questions keeps each section's type runs, at least one question per run", () => {
    const section = (id: string): SectionSpec => ({ id, basis: "format", title_template: id, questions: [...mc(1, 8), ...sa(5, 2)] });
    const s = styleV2([section("s1"), section("s2")]);
    const bp = BlueprintSchema.parse(planExam(s, flat, { ...options, question_count: 10 }).data);
    expect(bp.slots).toHaveLength(10);
    for (const id of ["s1", "s2"]) {
      expect(bp.slots.filter((x) => x.section_id === id).map((x) => x.type)).toEqual([
        "multiple_choice", "multiple_choice", "multiple_choice", "multiple_choice", "short_answer",
      ]);
    }
    expect(bp.slots.map((x) => x.number)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it("keeps a run alive when scaling down hard, and names the section when there are fewer questions than runs", () => {
    const section = (id: string): SectionSpec => ({ id, basis: "format", title_template: id, questions: [...mc(1, 8), ...sa(5, 2)] });
    const s = styleV2([section("s1"), section("s2")]);
    const four = BlueprintSchema.parse(planExam(s, flat, { ...options, question_count: 4 }).data);
    for (const id of ["s1", "s2"]) {
      expect(four.slots.filter((x) => x.section_id === id).map((x) => x.type)).toEqual(["multiple_choice", "short_answer"]);
    }
    const tooFew = planExam(s, flat, { ...options, question_count: 3 });
    expect(tooFew.data).toBeNull();
    expect(tooFew.error).toContain("s2");
  });

  it("a run's k-th slot copies the run's k modulo length-th style slot when it grows", () => {
    const s = styleV2([{ id: "s1", basis: "format", title_template: "A", questions: [{ type: "multiple_choice", points: 1 }, { type: "multiple_choice", points: 3 }] }]);
    const bp = BlueprintSchema.parse(planExam(s, flat, { ...options, question_count: 5 }).data);
    expect(bp.slots.map((x) => x.points)).toEqual([1, 3, 1, 3, 1]);
  });

  it("fills {points} from the scaled points", () => {
    const section = (id: string): SectionSpec => ({ id, basis: "format", title_template: `${id} ({points} points)`, questions: [...mc(1, 8), ...sa(5, 2)] });
    const s = styleV2([section("S1"), section("S2")]);
    const unscaled = BlueprintSchema.parse(planExam(s, flat, options).data);
    expect(unscaled.sections.map((x) => x.title)).toEqual(["S1 (18 points)", "S2 (18 points)"]);
    const scaled = BlueprintSchema.parse(planExam(s, flat, { ...options, question_count: 10 }).data);
    expect(scaled.sections.map((x) => x.title)).toEqual(["S1 (9 points)", "S2 (9 points)"]);
    const fractional = styleV2([{ id: "s1", basis: "format", title_template: "{points} pts", questions: [...mc(2.5, 3)] }]);
    expect(BlueprintSchema.parse(planExam(fractional, flat, options).data).sections[0]!.title).toBe("7.5 pts");
  });

  it("an excluded unit's topics get no slots", () => {
    const set = unitMaterials([
      { name: "A", topics: [{ id: "a1", weight: 1 }, { id: "a2", weight: 4, excluded: true }] },
      { name: "B", topics: [{ id: "b1", weight: 2, excluded: true }, { id: "b2", weight: 2, excluded: true }] },
      { name: "C", topics: [{ id: "c1", weight: 1 }] },
    ]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "{topic}", questions: mc(1, 4) },
      { id: "s2", basis: "topic", title_template: "{topic}", questions: mc(1, 4) },
    ]);
    const bp = BlueprintSchema.parse(planExam(s, set, options).data);
    expect(topicsOf(bp, "s1")).toEqual(new Set(["a1"]));
    expect(topicsOf(bp, "s2")).toEqual(new Set(["c1"]));
    expect(bp.sections.map((x) => x.title)).toEqual(["A", "C"]);
    expect(bp.slots.every((x) => !["a2", "b1", "b2"].includes(x.topic_id))).toBe(true);
  });

  it("is repeatable for the same seed and version", () => {
    const set = unitMaterials([
      { name: "A", topics: [{ id: "a1", weight: 1 }, { id: "a2", weight: 1 }] },
      { name: "B", topics: [{ id: "b1", weight: 1 }] },
    ]);
    const s = styleV2([
      { id: "s1", basis: "topic", title_template: "{topic}", questions: mc(1, 8) },
      { id: "s2", basis: "topic", title_template: "{topic}", questions: mc(1, 4) },
    ]);
    expect(planExam(s, set, options).data).toEqual(planExam(s, set, options).data);
  });
});
