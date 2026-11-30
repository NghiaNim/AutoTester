import { describe, expect, it } from "vitest";
import { planExam } from "@/lib/pipeline";
import { BlueprintSchema, StyleProfileSchema } from "@/lib/schemas";
import type { MaterialSet, StyleProfile } from "@/lib/schemas";

const style: StyleProfile = StyleProfileSchema.parse({
  schema_version: 1,
  name: "Unit test",
  time_limit: { minutes: 50, provenance: "stated" },
  total_points: { value: 30, provenance: "stated" },
  sections: [
    { id: "s1", title: "Part A", instructions: "", question_type: "multiple_choice", count: 20, points_per_question: Array(20).fill(1) },
    { id: "s2", title: "Part B", instructions: "", question_type: "short_answer", count: 2, points_per_question: [5, 5] },
  ],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 5, max: 30 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 6 }, show_work: false },
  ],
  difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
  voice_notes: [],
  exemplars: [],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "after_stem" },
  not_reproduced: [],
  disagreements: [],
  source_samples: ["a.docx"],
});

function materials(chunkCount: number, topics: { weight: number; excluded?: boolean; chunks?: number[] }[]): MaterialSet {
  const chunks = Array.from({ length: chunkCount }, (_, i) => ({ id: `c-${i}`, text: `chunk ${i}`, source: { kind: "topic_list" as const } }));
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
    const mixed = StyleProfileSchema.parse({ ...style, sections: [{ ...style.sections[1]!, count: 2, points_per_question: [4, 6] }], question_types: [style.question_types[1]!] });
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
    expect(result.error).toMatch(/\b10\b/);
  });

  it("plans from a topic list as general knowledge", () => {
    const list: MaterialSet = {
      schema_version: 1,
      id: "ms-list",
      chunks: [],
      topics: [
        { id: "t1", name: "Hot spots", weight: 1, chunk_ids: [], excluded: false },
        { id: "t2", name: "Transform boundaries", weight: 1, chunk_ids: [], excluded: false },
      ],
      topic_list_only: true,
    };
    const bp = BlueprintSchema.parse(planExam(style, list, { ...options, time_limit_minutes: 30 }).data);
    expect(bp.general_knowledge).toBe(true);
    expect(bp.time_limit_minutes).toBe(30);
    expect(bp.slots.every((s) => s.chunk_ids.length === 0)).toBe(true);
  });
});
