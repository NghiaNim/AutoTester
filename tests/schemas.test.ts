import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AnswerKeySchema,
  AttemptSchema,
  BlueprintSchema,
  ExamSchema,
  GradeReportSchema,
  MaterialSetSchema,
  ReadingSetSchema,
  RenderedExamSchema,
  StyleProfileSchema,
  formatPoints,
  isObjectiveType,
  rubricMaxPoints,
  sectionPoints,
  styleQuestionCount,
  styleSectionPointsSum,
  typeRuns,
} from "@/lib/schemas";
import type { StyleSection } from "@/lib/schemas";

const clone = <T>(value: T): T => structuredClone(value);

const style = {
  schema_version: 2,
  name: "Quiz",
  general_instructions: "",
  time_limit: { minutes: 20, provenance: "stated" },
  total_points: { value: 7, provenance: "estimated" },
  sections: [
    { id: "s1", basis: "format", title_template: "Part A", instructions: "Circle one.", questions: [{ type: "multiple_choice", points: 1, parts: null }, { type: "multiple_choice", points: 1, parts: null }] },
    { id: "s2", basis: "format", title_template: "Part B", instructions: "Answer briefly.", questions: [{ type: "short_answer", points: 5, parts: null }] },
  ],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 8, max: 30 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 4 }, show_work: false },
  ],
  difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
  voice_notes: [],
  exemplars: [{ question_type: "multiple_choice", text: "Which ...?", never_copy: true }],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "after_stem", part_points: "none" },
  not_reproduced: ["diagrams"],
  disagreements: [],
  source_samples: ["a.pdf"],
};

const exam = {
  schema_version: 1,
  id: "exam-1",
  title: "Quiz",
  version: 1,
  general_knowledge: false,
  time_limit_minutes: 20,
  general_instructions: "",
  total_points: 6,
  sections: [{ id: "s1", title: "Part A", instructions: "" }],
  questions: [
    {
      number: 1, section_id: "s1", type: "multiple_choice", prompt_md: "Pick one.",
      options: [{ label: "A", text_md: "x" }, { label: "B", text_md: "y" }], matching: null, parts: null,
      points: 1, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c1"],
    },
    {
      number: 2, section_id: "s1", type: "short_answer", prompt_md: "Explain $x^2$.",
      options: null, matching: null, parts: null,
      points: 5, answer_space: { kind: "lines", lines: 4 }, topic_id: "t2", source_chunk_ids: ["c1"],
    },
  ],
};

const levels = [
  { name: "Excellent", description: "", percentage: 100 },
  { name: "Good", description: "", percentage: 75 },
  { name: "Developing", description: "", percentage: 50 },
  { name: "Beginning", description: "", percentage: 25 },
];

const key = {
  schema_version: 1,
  exam_id: "exam-1",
  entries: [
    { number: 1, answer: { kind: "option", label: "B" }, reference_solution_md: "B, because.", rubric: null, common_mistakes: [] },
    {
      number: 2, answer: { kind: "open" }, reference_solution_md: "It is a square.",
      rubric: { kind: "criteria", criteria: [{ name: "Accuracy", description: "", points: 5, part: null, levels }] }, common_mistakes: ["confuses with 2x"],
    },
  ],
};

const report = {
  schema_version: 1,
  exam_id: "exam-1",
  attempt_id: "a1",
  questions: [
    { number: 1, type: "multiple_choice", topic_id: "t1", points: 1, max_points: 1, graded_by: "code", criteria: [], feedback: "Correct.", correct_solution_md: "B", confidence: 1 },
    {
      number: 2, type: "short_answer", topic_id: "t2", points: 2.5, max_points: 5, graded_by: "model",
      criteria: [{ criterion_name: "Accuracy", level: "Developing", points_earned: 2.5, points_possible: 5, reasoning: "Half right." }],
      feedback: "Partly.", correct_solution_md: "It is a square.", confidence: 0.8,
    },
  ],
  total_points: 3.5,
  max_points: 6,
  by_topic: [{ key: "t1", points: 1, max_points: 1 }, { key: "t2", points: 2.5, max_points: 5 }],
  by_type: [{ key: "multiple_choice", points: 1, max_points: 1 }, { key: "short_answer", points: 2.5, max_points: 5 }],
  time_used_minutes: 18,
  minutes_late: 0,
};

describe("StyleProfile", () => {
  it("accepts a consistent profile", () => {
    expect(StyleProfileSchema.safeParse(style).success).toBe(true);
  });
  it("rejects a section type that question_types does not describe", () => {
    const bad = clone(style);
    bad.sections[1]!.questions[0]!.type = "essay";
    expect(StyleProfileSchema.safeParse(bad).success).toBe(false);
  });
  it("rejects an estimated total that differs from the section sum", () => {
    const bad = clone(style);
    bad.total_points.value = 10;
    expect(StyleProfileSchema.safeParse(bad).success).toBe(false);
  });
  it("keeps a stated total even when the sections disagree, so the mismatch can be shown", () => {
    const stated = clone(style);
    stated.total_points = { value: 10, provenance: "stated" };
    expect(StyleProfileSchema.safeParse(stated).success).toBe(true);
  });
  it("rejects a difficulty mix that does not sum to 1", () => {
    const bad = clone(style);
    bad.difficulty_mix.recall = 0.9;
    expect(StyleProfileSchema.safeParse(bad).success).toBe(false);
  });
});

describe("MaterialSet", () => {
  const set = {
    schema_version: 1, id: "m1",
    chunks: [{ id: "c1", text: "Fact.", source: { kind: "file", file: "deck.pptx", page: null, slide: 2 } }],
    topics: [{ id: "t1", name: "Topic", weight: 1, chunk_ids: ["c1"], excluded: false, unit: "Unit 1" }],
    topic_list_only: false,
  };
  it("accepts grounded material", () => {
    expect(MaterialSetSchema.safeParse(set).success).toBe(true);
  });
  it("never accepts empty content unless it is a topic list", () => {
    expect(MaterialSetSchema.safeParse({ ...set, chunks: [], topics: [{ ...set.topics[0], chunk_ids: [] }] }).success).toBe(false);
    expect(MaterialSetSchema.safeParse({ ...set, chunks: [], topics: [{ ...set.topics[0], chunk_ids: [] }], topic_list_only: true }).success).toBe(true);
  });
  it("rejects a topic that cites an unknown chunk", () => {
    expect(MaterialSetSchema.safeParse({ ...set, topics: [{ ...set.topics[0], chunk_ids: ["nope"] }] }).success).toBe(false);
  });
});

describe("Blueprint", () => {
  const slot = { number: 1, section_id: "s1", type: "multiple_choice", points: 1, difficulty: "recall", topic_id: "t1", chunk_ids: ["c1"], parts: null };
  const bp = { schema_version: 1, id: "b1", style_name: "Quiz", material_set_id: "m1", version: 1, general_knowledge: false, time_limit_minutes: 20, sections: [{ id: "s1", title: "Part A", instructions: "" }], slots: [slot] };
  it("accepts numbered, grounded slots", () => {
    expect(BlueprintSchema.safeParse(bp).success).toBe(true);
  });
  it("rejects misnumbered slots and ungrounded slots", () => {
    expect(BlueprintSchema.safeParse({ ...bp, slots: [{ ...slot, number: 2 }] }).success).toBe(false);
    expect(BlueprintSchema.safeParse({ ...bp, slots: [{ ...slot, chunk_ids: [] }] }).success).toBe(false);
    expect(BlueprintSchema.safeParse({ ...bp, general_knowledge: true, slots: [{ ...slot, chunk_ids: [] }] }).success).toBe(true);
  });
});

describe("Exam", () => {
  it("accepts a consistent exam", () => {
    expect(ExamSchema.safeParse(exam).success).toBe(true);
  });
  it("rejects any extra field, so answer-key data cannot ride along", () => {
    expect(ExamSchema.safeParse({ ...exam, answer_key: key }).success).toBe(false);
  });
  it("rejects a total that is not the sum of question points", () => {
    expect(ExamSchema.safeParse({ ...exam, total_points: 7 }).success).toBe(false);
  });
  it("requires options exactly for choice questions", () => {
    const bad = clone(exam);
    bad.questions[0]!.options = null as never;
    expect(ExamSchema.safeParse(bad).success).toBe(false);
  });
  it("requires a page-ordered layout manifest once rendered", () => {
    const page = (n: number) => ({ page: n, qr_payload: `exam-1/${n}`, questions: [] });
    const manifest = { paper_size: "letter", unit: "pt", page_count: 2, pages: [page(1), page(2)] };
    expect(RenderedExamSchema.safeParse({ ...exam, layout_manifest: manifest }).success).toBe(true);
    expect(RenderedExamSchema.safeParse({ ...exam, layout_manifest: { ...manifest, pages: [page(2), page(1)] } }).success).toBe(false);
    expect(RenderedExamSchema.safeParse(exam).success).toBe(false);
  });
});

describe("AnswerKey", () => {
  it("accepts objective and open entries", () => {
    expect(AnswerKeySchema.safeParse(key).success).toBe(true);
  });
  it("requires a rubric for open-ended questions", () => {
    const bad = clone(key);
    bad.entries[1]!.rubric = null as never;
    expect(AnswerKeySchema.safeParse(bad).success).toBe(false);
  });
  it("accepts step marks and sums rubric points", () => {
    const steps = { kind: "steps" as const, steps: [{ description: "Sets up", points: 2, part: null }, { description: "Solves", points: 3, part: null }] };
    const withSteps = clone(key);
    withSteps.entries[1]!.rubric = steps as never;
    expect(AnswerKeySchema.safeParse(withSteps).success).toBe(true);
    expect(rubricMaxPoints(steps)).toBe(5);
  });
});

describe("Attempt", () => {
  const attempt = {
    schema_version: 1, id: "a1", exam_id: "exam-1", status: "not_started", started_at: null,
    duration_minutes: 20, extra_time_factor: 1, submitted_at: null, minutes_late: 0, pages: [],
  };
  it("ties started_at and submitted_at to the status", () => {
    expect(AttemptSchema.safeParse(attempt).success).toBe(true);
    expect(AttemptSchema.safeParse({ ...attempt, status: "in_progress" }).success).toBe(false);
    expect(AttemptSchema.safeParse({ ...attempt, status: "in_progress", started_at: "2026-11-12T10:00:00Z" }).success).toBe(true);
    expect(AttemptSchema.safeParse({ ...attempt, status: "graded", started_at: "2026-11-12T10:00:00Z" }).success).toBe(false);
  });
  it("rejects an extra-time factor that would shorten the test", () => {
    expect(AttemptSchema.safeParse({ ...attempt, extra_time_factor: 0.5 }).success).toBe(false);
  });
});

describe("Reading", () => {
  const set = (reading: object) => ({
    schema_version: 1, exam_id: "exam-1",
    page_report: { expected_pages: 1, missing: [], duplicate: [], foreign: [] },
    readings: [{ number: 1, state: "answered", transcription: null, selected_option: "B", confidence: 0.9, page: 1, ...reading }],
  });
  it("accepts an answered reading", () => {
    expect(ReadingSetSchema.safeParse(set({})).success).toBe(true);
  });
  it("never lets a blank carry an answer", () => {
    expect(ReadingSetSchema.safeParse(set({ state: "blank" })).success).toBe(false);
    expect(ReadingSetSchema.safeParse(set({ state: "blank", selected_option: null })).success).toBe(true);
  });
  it("rejects an answered reading with nothing in it", () => {
    expect(ReadingSetSchema.safeParse(set({ selected_option: null, transcription: "  " })).success).toBe(false);
  });
});

describe("GradeReport", () => {
  it("accepts a report whose totals add up", () => {
    expect(GradeReportSchema.safeParse(report).success).toBe(true);
  });
  it("rejects a total that is not the sum of the questions", () => {
    expect(GradeReportSchema.safeParse({ ...report, total_points: 4 }).success).toBe(false);
  });
  it("rejects points outside zero to the maximum", () => {
    const over = clone(report);
    over.questions[0]!.points = 2;
    over.total_points = 4.5;
    expect(GradeReportSchema.safeParse(over).success).toBe(false);
    const under = clone(report);
    under.questions[0]!.points = -1;
    expect(GradeReportSchema.safeParse(under).success).toBe(false);
  });
  it("rejects a breakdown that does not add up to the total", () => {
    expect(GradeReportSchema.safeParse({ ...report, by_topic: [report.by_topic[0]] }).success).toBe(false);
  });
});

describe("question types", () => {
  it("separates objective from open-ended", () => {
    expect(isObjectiveType("multiple_choice")).toBe(true);
    expect(isObjectiveType("numeric")).toBe(true);
    expect(isObjectiveType("essay")).toBe(false);
    expect(isObjectiveType("worked_problem")).toBe(false);
  });
});

// ---- Study MVP, task 1: contracts for any exam structure (schema v2) ----

const styleV2 = {
  schema_version: 2,
  name: "Mixed midterm",
  time_limit: { minutes: 50, provenance: "stated" },
  total_points: { value: 10, provenance: "estimated" },
  general_instructions: "Closed book.",
  sections: [
    {
      id: "s1", basis: "topic", title_template: "I. {topic} ({points} points)", instructions: "Answer all.",
      questions: [
        { type: "multiple_choice", points: 1, parts: null },
        { type: "multiple_choice", points: 2, parts: null },
        { type: "short_answer", points: 5, parts: [{ label: "(a)", points: 2 }, { label: "(b)", points: 3 }] },
      ],
    },
    {
      id: "s2", basis: "format", title_template: "II. Free response", instructions: "",
      questions: [{ type: "short_answer", points: 2, parts: null }],
    },
  ],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 5, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 8, max: 30 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 4 }, show_work: false },
  ],
  difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
  voice_notes: [],
  exemplars: [],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "after_stem", part_points: "with_parts" },
  not_reproduced: [],
  disagreements: [],
  source_samples: ["a.pdf"],
};

/** Guards every rejection test: the unmodified v2 profile must be valid, so a rejection is for the reason under test. */
function expectBaseValid(): void {
  expect(issueMessages(StyleProfileSchema.safeParse(styleV2))).toEqual([]);
}

function issueMessages(result: { success: boolean; error?: { issues: { message: string }[] } }): string[] {
  return result.error?.issues.map((i) => i.message) ?? [];
}

describe("StyleProfile v2", () => {
  it("style v2 accepts a topic section mixing multiple choice and a two-part short answer", () => {
    const result = StyleProfileSchema.safeParse(styleV2);
    expect(issueMessages(result)).toEqual([]);
    expect(result.success).toBe(true);
  });

  it("rejects the v1 version literal", () => {
    expectBaseValid();
    expect(StyleProfileSchema.safeParse({ ...clone(styleV2), schema_version: 1 }).success).toBe(false);
  });

  it("requires general_instructions and layout.part_points", () => {
    expectBaseValid();
    const noInstructions = clone(styleV2) as Record<string, unknown>;
    delete noInstructions.general_instructions;
    expect(StyleProfileSchema.safeParse(noInstructions).success).toBe(false);
    const noPartPoints = clone(styleV2);
    delete (noPartPoints.layout as Record<string, unknown>).part_points;
    expect(StyleProfileSchema.safeParse(noPartPoints).success).toBe(false);
    const badPartPoints = clone(styleV2);
    (badPartPoints.layout as Record<string, unknown>).part_points = "somewhere";
    expect(StyleProfileSchema.safeParse(badPartPoints).success).toBe(false);
  });

  it("rejects a slot whose parts do not add up", () => {
    expectBaseValid();
    const bad = clone(styleV2);
    bad.sections[0]!.questions[2]!.parts = [{ label: "(a)", points: 2 }, { label: "(b)", points: 2 }];
    const result = StyleProfileSchema.safeParse(bad);
    expect(result.success).toBe(false);
    expect(issueMessages(result).some((m) => m.includes("parts must add up"))).toBe(true);
  });

  it("rejects a slot with a single part", () => {
    expectBaseValid();
    const bad = clone(styleV2);
    bad.sections[0]!.questions[2]!.parts = [{ label: "(a)", points: 5 }];
    expect(StyleProfileSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a section using a type question_types does not describe", () => {
    expectBaseValid();
    const bad = clone(styleV2);
    bad.sections[1]!.questions[0]!.type = "essay";
    const result = StyleProfileSchema.safeParse(bad);
    expect(result.success).toBe(false);
    expect(issueMessages(result).some((m) => m.includes("essay") && m.includes("question_types does not describe it"))).toBe(true);
  });

  it("rejects duplicate section ids", () => {
    expectBaseValid();
    const bad = clone(styleV2);
    bad.sections[1]!.id = "s1";
    const result = StyleProfileSchema.safeParse(bad);
    expect(result.success).toBe(false);
    expect(issueMessages(result)).toContain("section ids must be unique");
  });

  it("rejects an estimated total that differs from the sum of slot points", () => {
    expectBaseValid();
    const bad = clone(styleV2);
    bad.total_points.value = 11;
    expect(StyleProfileSchema.safeParse(bad).success).toBe(false);
    const stated = clone(styleV2);
    stated.total_points = { value: 11, provenance: "stated" };
    expect(StyleProfileSchema.safeParse(stated).success).toBe(true);
  });

  it("rejects a section with no questions and a section basis outside topic or format", () => {
    expectBaseValid();
    const empty = clone(styleV2);
    empty.sections[1]!.questions = [];
    expect(StyleProfileSchema.safeParse(empty).success).toBe(false);
    const basis = clone(styleV2);
    basis.sections[1]!.basis = "chapter";
    expect(StyleProfileSchema.safeParse(basis).success).toBe(false);
  });

  it("both migrated gold style.json files parse as v2", async () => {
    for (const pack of ["mc-quiz", "worked-midterm"]) {
      const file = path.join(import.meta.dirname, "..", "fixtures", "packs", pack, "style.json");
      const raw = JSON.parse(await readFile(file, "utf8"));
      expect(raw.schema_version, pack).toBe(2);
      const result = StyleProfileSchema.safeParse(raw);
      expect(issueMessages(result), pack).toEqual([]);
      expect(result.success, pack).toBe(true);
    }
  });
});

describe("style helpers", () => {
  const parsed = () => StyleProfileSchema.parse(styleV2);
  it("counts questions and sums points across slots", () => {
    const profile = parsed();
    expect(styleQuestionCount(profile)).toBe(4);
    expect(styleSectionPointsSum(profile)).toBe(10);
  });
  it("sectionPoints adds up a section's slots", () => {
    const profile = parsed();
    expect(sectionPoints(profile.sections[0]!)).toBe(8);
    expect(sectionPoints(profile.sections[1]!)).toBe(2);
  });
  it("typeRuns lists consecutive runs of one type, in order", () => {
    const profile = parsed();
    expect(typeRuns(profile.sections[0]!)).toEqual([
      { type: "multiple_choice", count: 2 },
      { type: "short_answer", count: 1 },
    ]);
    const interleaved = {
      ...profile.sections[0]!,
      questions: ["multiple_choice", "short_answer", "multiple_choice", "multiple_choice"].map((type) => ({ type, points: 1, parts: null })),
    } as StyleSection;
    expect(typeRuns(interleaved)).toEqual([
      { type: "multiple_choice", count: 1 },
      { type: "short_answer", count: 1 },
      { type: "multiple_choice", count: 2 },
    ]);
  });
  it("formatPoints writes whole numbers without a decimal point", () => {
    expect(formatPoints(25)).toBe("25");
    expect(formatPoints(2.5)).toBe("2.5");
    expect(formatPoints(7.5)).toBe("7.5");
  });
});

describe("v2 material, blueprint, exam, rubric fields", () => {
  const topic = { id: "t1", name: "Topic", weight: 1, chunk_ids: ["c1"], excluded: false, unit: "Unit 1" };
  const set = {
    schema_version: 1, id: "m1",
    chunks: [{ id: "c1", text: "Fact.", source: { kind: "file", file: "deck.pptx", page: null, slide: 2 } }],
    topics: [topic],
    topic_list_only: false,
  };
  it("a material topic carries a non-empty unit", () => {
    expect(MaterialSetSchema.safeParse(set).success).toBe(true);
    const noUnit: Record<string, unknown> = { ...topic };
    delete noUnit.unit;
    expect(MaterialSetSchema.safeParse({ ...set, topics: [noUnit] }).success).toBe(false);
    expect(MaterialSetSchema.safeParse({ ...set, topics: [{ ...topic, unit: "" }] }).success).toBe(false);
  });

  const slot = { number: 1, section_id: "s1", type: "short_answer", points: 7, difficulty: "recall", topic_id: "t1", chunk_ids: ["c1"], parts: [{ label: "(i)", points: 3 }, { label: "(ii)", points: 4 }] };
  const bp = {
    schema_version: 1, id: "b1", style_name: "Quiz", material_set_id: "m1", version: 1, general_knowledge: false, time_limit_minutes: 20,
    sections: [{ id: "s1", title: "I. Topic (7 points)", instructions: "" }],
    slots: [slot],
  };
  it("a blueprint carries sections and slot parts", () => {
    expect(BlueprintSchema.safeParse(bp).success).toBe(true);
    expect(BlueprintSchema.safeParse({ ...bp, slots: [{ ...slot, parts: null }] }).success).toBe(true);
    const noSections: Record<string, unknown> = { ...bp };
    delete noSections.sections;
    expect(BlueprintSchema.safeParse(noSections).success).toBe(false);
    expect(BlueprintSchema.safeParse({ ...bp, sections: [] }).success).toBe(false);
    const noParts: Record<string, unknown> = { ...slot };
    delete noParts.parts;
    expect(BlueprintSchema.safeParse({ ...bp, slots: [noParts] }).success).toBe(false);
    expect(BlueprintSchema.safeParse({ ...bp, slots: [{ ...slot, parts: [{ label: "(i)", points: 7 }] }] }).success).toBe(false);
  });

  const examV2 = (parts: unknown) => {
    const e = clone(exam) as Record<string, unknown> & { questions: Record<string, unknown>[] };
    e.general_instructions = "Closed book.";
    e.questions[0]!.parts = null;
    e.questions[1]!.parts = parts;
    return e;
  };
  const goodParts = [
    { label: "(a)", prompt_md: "State it.", points: 2 },
    { label: "(b)", prompt_md: "Prove it.", points: 3 },
  ];
  it("an exam carries general_instructions and question parts that add up", () => {
    expect(ExamSchema.safeParse(examV2(goodParts)).success).toBe(true);
    expect(ExamSchema.safeParse(examV2(null)).success).toBe(true);
    const noInstructions = examV2(null);
    delete noInstructions.general_instructions;
    expect(ExamSchema.safeParse(noInstructions).success).toBe(false);
  });
  it("exam rejects parts that do not add up to the question's points", () => {
    expect(ExamSchema.safeParse(examV2(goodParts)).success).toBe(true);
    const bad = examV2([{ ...goodParts[0]!, points: 1 }, goodParts[1]!]);
    const result = ExamSchema.safeParse(bad);
    expect(result.success).toBe(false);
    expect(RenderedExamSchema.safeParse({ ...bad, layout_manifest: { paper_size: "letter", unit: "pt", page_count: 1, pages: [{ page: 1, qr_payload: "exam-1/1", questions: [] }] } }).success).toBe(false);
    expect(ExamSchema.safeParse(examV2([goodParts[0]!])).success).toBe(false);
  });

  it("rubric criteria and step marks carry a nullable part", () => {
    const entry = (rubric: unknown) => {
      const k = clone(key) as typeof key & { entries: Record<string, unknown>[] };
      k.entries[1]!.rubric = rubric as never;
      return k;
    };
    const criterion = { name: "Accuracy", description: "", points: 5, levels };
    expect(AnswerKeySchema.safeParse(entry({ kind: "criteria", criteria: [{ ...criterion, part: "(a)" }] })).success).toBe(true);
    expect(AnswerKeySchema.safeParse(entry({ kind: "criteria", criteria: [{ ...criterion, part: null }] })).success).toBe(true);
    expect(AnswerKeySchema.safeParse(entry({ kind: "criteria", criteria: [criterion] })).success).toBe(false);
    const step = { description: "Sets up", points: 2 };
    expect(AnswerKeySchema.safeParse(entry({ kind: "steps", steps: [{ ...step, part: "(b)" }, { ...step, part: null }] })).success).toBe(true);
    expect(AnswerKeySchema.safeParse(entry({ kind: "steps", steps: [step] })).success).toBe(false);
    expect(AnswerKeySchema.safeParse(entry({ kind: "criteria", criteria: [{ ...criterion, part: "" }] })).success).toBe(false);
  });
});
