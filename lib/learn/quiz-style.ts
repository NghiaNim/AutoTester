import { StyleProfileSchema } from "@/lib/schemas";
import type { QuestionType, StyleProfile, StyleSlot } from "@/lib/schemas";

/** Quiz lengths the learner can pick. */
export const QUIZ_SIZES = [5, 10, 15] as const;

/** One slot per question, cycling through this pattern: mostly multiple choice, some true/false and short answer. */
const PATTERN: { type: QuestionType; points: number }[] = [
  { type: "multiple_choice", points: 1 },
  { type: "multiple_choice", points: 1 },
  { type: "true_false", points: 1 },
  { type: "multiple_choice", points: 1 },
  { type: "short_answer", points: 2 },
];

/**
 * The built-in style of an on-screen quiz. Quizzes have no teacher samples, so code describes the format
 * and the exam writer and its checks do the rest.
 */
export function quizStyle(size: number): StyleProfile {
  const questions: StyleSlot[] = Array.from({ length: size }, (_, i) => ({ ...PATTERN[i % PATTERN.length]!, parts: null }));
  const total = questions.reduce((sum, q) => sum + q.points, 0);
  return StyleProfileSchema.parse({
    schema_version: 2,
    name: "Quiz",
    general_instructions: "",
    time_limit: { minutes: Math.max(5, Math.ceil(size * 1.5)), provenance: "estimated" },
    total_points: { value: total, provenance: "estimated" },
    sections: [{ id: "s1", basis: "format", title_template: "Quiz", instructions: "", questions }],
    question_types: [
      { question_type: "multiple_choice", stem_words: { min: 8, max: 45 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
      { question_type: "true_false", stem_words: { min: 6, max: 35 }, options: { count: 2, labels: ["True", "False"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
      { question_type: "short_answer", stem_words: { min: 8, max: 45 }, options: null, sub_parts: null, answer_space: { kind: "lines", lines: 4 }, show_work: false },
    ],
    difficulty_mix: { recall: 0.3, apply: 0.5, analyze: 0.2 },
    voice_notes: [
      "A study quiz: each question checks understanding of an idea taught in the source material, not trivia about slide layout, titles or exact wording.",
      "Wrong options are plausible misconceptions a learner might hold, of similar length to the correct one.",
      "Short-answer questions ask for one or two sentences of explanation and are answerable from the source material alone.",
      "Write in plain, direct English addressed to the learner.",
    ],
    exemplars: [],
    layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "none", part_points: "none" },
    not_reproduced: [],
    disagreements: [],
    source_samples: [],
  });
}
