import { ExamSchema } from "@/lib/schemas";
import type { Exam, StyleProfile } from "@/lib/schemas";

export const LETTER_LAYOUT: StyleProfile["layout"] = {
  paper_size: "letter",
  columns: 1,
  numbering: "continuous",
  number_format: "1.",
  points_placement: "after_stem",
  part_points: "none",
};

const ORGANELLES = ["Nucleus", "Mitochondrion", "Ribosome", "Golgi apparatus", "Lysosome", "Chloroplast", "Vacuole", "Centriole"];

/** An exam of `count` four-option multiple-choice questions in one section. */
export function mcExam(count: number, overrides: Partial<Exam> = {}): Exam {
  return ExamSchema.parse({
    schema_version: 1,
    id: "ex-test123",
    title: "BIOL 101 unit quiz — Practice test, version 1",
    version: 1,
    general_knowledge: false,
    time_limit_minutes: 25,
    general_instructions: "",
    total_points: count,
    sections: [{ id: "s1", title: "Part A", instructions: "Choose the ONE best answer for each question." }],
    questions: Array.from({ length: count }, (_, i) => ({
      number: i + 1,
      section_id: "s1",
      type: "multiple_choice",
      prompt_md: `Question ${i + 1}: which organelle is described by clue number ${i + 1} in the notes on cell structure?`,
      options: ["A", "B", "C", "D"].map((label, j) => ({ label, text_md: ORGANELLES[(i + j) % ORGANELLES.length]! })),
      matching: null,
      parts: null,
      points: 1,
      answer_space: { kind: "mark_option", lines: 0 },
      topic_id: "t1",
      source_chunk_ids: ["c1"],
    })),
    ...overrides,
  });
}
