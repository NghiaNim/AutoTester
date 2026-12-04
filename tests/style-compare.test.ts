import { describe, expect, it } from "vitest";
import { compareStyle, STYLE_FIELDS } from "@/evals/lib/style-compare";
import { StyleProfileSchema } from "@/lib/schemas";
import type { StyleProfile } from "@/lib/schemas";

type Slot = { type: "multiple_choice" | "short_answer"; points: number; parts: { label: string; points: number }[] | null };
const mc = (count: number, points = 1): Slot[] => Array.from({ length: count }, () => ({ type: "multiple_choice", points, parts: null }));
const sa = (count: number, points = 5, parts: Slot["parts"] = null): Slot[] => Array.from({ length: count }, () => ({ type: "short_answer", points, parts }));

function profile(sections: { id: string; questions: Slot[] }[]): StyleProfile {
  return StyleProfileSchema.parse({
    schema_version: 2,
    name: "Compare",
    time_limit: { minutes: 50, provenance: "stated" },
    total_points: { value: 100, provenance: "stated" },
    general_instructions: "",
    sections: sections.map((s) => ({ id: s.id, basis: "format", title_template: s.id, instructions: "", questions: s.questions })),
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

const field = (rows: ReturnType<typeof compareStyle>, name: string) => rows.find((r) => r.field === name)!;

describe("compareStyle v2", () => {
  const twoSections = () =>
    profile([
      { id: "s1", questions: [...mc(8), ...sa(2)] },
      { id: "s2", questions: [...mc(8), ...sa(2)] },
    ]);

  it("section order is written `multiple_choice×8, short_answer×2 > …`", () => {
    const p = twoSections();
    const row = field(compareStyle(p, p), "section_order");
    expect(row.expected).toBe("multiple_choice×8, short_answer×2 > multiple_choice×8, short_answer×2");
    expect(row.actual).toBe(row.expected);
    expect(row.exact).toBe(true);
  });

  it("lists type runs in order, so interleaved slots do not collapse into one count", () => {
    const interleaved = profile([{ id: "s1", questions: [...mc(1), ...sa(1), ...mc(2)] }]);
    expect(field(compareStyle(interleaved, interleaved), "section_order").expected).toBe("multiple_choice×1, short_answer×1, multiple_choice×2");
  });

  it("flags a different run structure in section_order", () => {
    const other = profile([
      { id: "s1", questions: [...mc(8), ...sa(2)] },
      { id: "s2", questions: [...mc(10)] },
    ]);
    const row = field(compareStyle(twoSections(), other), "section_order");
    expect(row.exact).toBe(false);
    expect(row.off_by).toBe(1);
  });

  it("a profile whose free-form slot differs only in parts compares exact on all six fields", () => {
    const whole = profile([{ id: "s1", questions: [...mc(2), ...sa(1, 7)] }]);
    const parted = profile([{ id: "s1", questions: [...mc(2), ...sa(1, 7, [{ label: "(i)", points: 3 }, { label: "(ii)", points: 4 }])] }]);
    const rows = compareStyle(whole, parted);
    expect(rows.map((r) => r.field)).toEqual([...STYLE_FIELDS]);
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.exact && r.off_by === 0)).toBe(true);
  });

  it("counts questions across all slots", () => {
    const p = twoSections();
    const row = field(compareStyle(p, p), "question_count");
    expect(row.expected).toBe("20");
  });
});
