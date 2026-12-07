import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import type { StructuredRequest } from "@/lib/openrouter/client";
import { AnswerKeySchema, ExamSchema, MaterialSetSchema } from "@/lib/schemas";
import type { AnswerKey, Exam, GradeReport, MaterialSet } from "@/lib/schemas";
import { fakeLlm } from "./fake-llm";
import type { FakeReply } from "./fake-llm";

export const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** A fresh empty folder under the OS temp dir, and a way to remove it. */
export async function tempDir(prefix = "mts-learn-") {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A minimal .pptx with one slide per entry; each entry is the slide's paragraphs. */
export async function makePptx(slides: string[][]): Promise<Uint8Array> {
  const zip = new JSZip();
  slides.forEach((paragraphs, i) => {
    const body = paragraphs.map((p) => `<a:p><a:r><a:t>${escapeXml(p)}</a:t></a:r></a:p>`).join("");
    zip.file(`ppt/slides/slide${i + 1}.xml`, `<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody>${body}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  });
  return zip.generateAsync({ type: "uint8array" });
}

/** Pseudo-words, so no two fake questions share content words. */
const SYLLABLES = ["ka", "lo", "mi", "ne", "su", "ta", "vo", "ri", "pe", "zu", "ba", "do"];
export const word = (n: number) => [0, 1, 2].map((i) => SYLLABLES[Math.floor(n / SYLLABLES.length ** i) % SYLLABLES.length]).join("") + "x";

/** Six slides: three about "alpha" (Unit One), three about "beta" (Unit Two); about 30 words each. */
export const DECK_SLIDES: string[][] = [1, 2, 3, 4, 5, 6].map((k) => {
  const marker = k <= 3 ? "alpha" : "beta";
  return [
    `Slide ${k}: the ${marker} method, part ${k}`,
    `The ${marker} method repeatedly halves the interval until the error falls below the chosen tolerance, and part ${k} explains why each step keeps the root inside the bracket.`,
  ];
});

export const userTextOf = (request: StructuredRequest<unknown>) => request.user.map((p) => (p.type === "text" ? p.text : "")).join("\n");

/** Chunk ids listed in a topic-map request, with their summary text. */
export const topicMapLines = (request: StructuredRequest<unknown>) =>
  [...userTextOf(request).matchAll(/^\[([0-9a-f]{8}-\d+)\] (.*)$/gm)].map((m) => ({ id: m[1]!, text: m[2]! }));

/** A topic map: unit "Unit One" with topic "Alpha topic" (alpha slides), unit "Unit Two" with topic "Beta topic" (beta slides). */
export const twoTopicMap = (request: StructuredRequest<unknown>) => {
  const lines = topicMapLines(request);
  return {
    units: [
      { name: "Unit One", topics: [{ name: "Alpha topic", weight: 1, chunk_ids: lines.filter((l) => l.text.includes("alpha")).map((l) => l.id) }] },
      { name: "Unit Two", topics: [{ name: "Beta topic", weight: 1, chunk_ids: lines.filter((l) => l.text.includes("beta")).map((l) => l.id) }] },
    ],
  };
};

export type QuizControl = {
  /** prompt_md of every choice question written → the correct label the writer was asked for. */
  targets: Map<string, string>;
  /** When true, the writer call fails. */
  failWriter: boolean;
};

/**
 * A scripted model for organizing and writing quizzes. Reference solutions, rubrics and common mistakes carry
 * the sentinels below, so a test can check that none of them reaches the browser before submission.
 * The solver finds the correct option from what the writer recorded, never from the question text.
 */
export const SENTINEL_REFSOL = "SENTINEL-REFSOL";
export const SENTINEL_RUBRIC = "SENTINEL-RUBRIC";
export const SENTINEL_MISTAKE = "SENTINEL-MISTAKE";

export function quizLlm(extra: Record<string, FakeReply> = {}) {
  const control: QuizControl = { targets: new Map(), failWriter: false };
  let written = 0;
  const llm = fakeLlm({
    topic_map: twoTopicMap,
    written_question: (request) => {
      if (control.failWriter) return new Error("writer is down");
      const type = /- Type: (.+)/.exec(request.system)?.[1]?.trim() ?? "";
      const n = written++;
      const base = 2000 + 20 * n;
      const prompt_md = `Which ${word(base)} ${word(base + 1)} ${word(base + 2)} ${word(base + 3)}?`;
      const common_mistakes = [`${SENTINEL_MISTAKE}-${n}`];
      const reference_solution_md = `${SENTINEL_REFSOL}-${n} from the slides.`;
      if (type === "short answer") {
        return {
          prompt_md,
          options: null,
          matching: null,
          parts: null,
          answer: { kind: "open" },
          reference_solution_md,
          rubric: { kind: "steps", steps: [{ description: `${SENTINEL_RUBRIC}-${n}`, points: 2, part: null }] },
          common_mistakes,
        };
      }
      const target = /correct answer is option ([A-Za-z]+)/.exec(request.system)?.[1] ?? (type === "true false" ? "True" : "A");
      control.targets.set(prompt_md, target);
      const options =
        type === "true false"
          ? [{ label: "True", text_md: "True" }, { label: "False", text_md: "False" }]
          : ["A", "B", "C", "D"].map((label, i) => ({ label, text_md: `${word(base + 4 + i)} ${word(base + 8 + i)}` }));
      return { prompt_md, options, matching: null, answer: { kind: "option", label: target }, reference_solution_md, rubric: null, common_mistakes };
    },
    solved_question: (request) => {
      const text = userTextOf(request);
      const hit = [...control.targets.entries()].find(([prompt]) => text.includes(prompt));
      return { answer: hit?.[1] ?? "?", other_defensible: [], reasoning: "From the slides." };
    },
    solved_open: { answer_md: "A complete answer." },
    open_agreement: { conflicts: [] },
    open_grade: (request) => {
      const name = /Step 1: (\S+)/.exec(userTextOf(request))?.[1] ?? "step";
      return { criteria: [{ criterion_name: name, level: null, points_earned: 2, reasoning: "Covers the point." }], feedback: "Well argued.", confidence: 0.9 };
    },
    ...extra,
  });
  return { llm, control };
}

/** A material set of `count` chunks of about 30 words each over three topics in two units. */
export function richSet(count = 12): MaterialSet {
  const chunks = Array.from({ length: count }, (_, i) => ({
    id: `c${i + 1}`,
    text: `Chunk ${i + 1}: ${Array.from({ length: 29 }, (_, j) => word(100 * i + j)).join(" ")}`,
    source: { kind: "file" as const, file: "deck.pptx", page: null, slide: i + 1 },
  }));
  const third = Math.ceil(count / 3);
  const ids = chunks.map((c) => c.id);
  return MaterialSetSchema.parse({
    schema_version: 1,
    id: "ms-rich",
    chunks,
    topics: [
      { id: "t1", name: "First topic", weight: 0.5, chunk_ids: ids.slice(0, third), excluded: false, unit: "Unit A" },
      { id: "t2", name: "Second topic", weight: 0.25, chunk_ids: ids.slice(third, 2 * third), excluded: false, unit: "Unit A" },
      { id: "t3", name: "Third topic", weight: 0.25, chunk_ids: ids.slice(2 * third), excluded: false, unit: "Unit B" },
    ],
    topic_list_only: false,
  });
}

/** A small set for views: c1 on slide 1 of deck.pptx, c2 on page 12 of Lecture 5.pdf. */
export const VIEW_SET: MaterialSet = MaterialSetSchema.parse({
  schema_version: 1,
  id: "ms-view",
  chunks: [
    { id: "c1", text: "# Scaled dot-product attention\nScores are divided by the square root of the key dimension.", source: { kind: "file", file: "deck.pptx", page: null, slide: 1 } },
    { id: "c2", text: "Multi-head attention\nSeveral heads attend in parallel.", source: { kind: "file", file: "Lecture 5.pdf", page: 12, slide: null } },
  ],
  topics: [{ id: "t1", name: "Self-attention", weight: 1, chunk_ids: ["c1", "c2"], excluded: false, unit: "Lecture 5" }],
  topic_list_only: false,
});

const MC_OPTIONS = ["Embedding", "Attention", "Softmax", "Dropout"].map((text_md, i) => ({ label: "ABCD"[i]!, text_md }));

/**
 * An exam of six questions (MC, TF, short answer, fill-in, numeric, MC; 7 points) and its key.
 * Every key entry carries sentinels that the exam itself never contains.
 */
export const VIEW_EXAM: Exam = ExamSchema.parse({
  schema_version: 1,
  id: "ex-view",
  title: "Quiz: Self-attention",
  version: 1,
  general_knowledge: false,
  time_limit_minutes: 15,
  general_instructions: "",
  total_points: 7,
  sections: [{ id: "quiz", title: "Quiz", instructions: "" }],
  questions: [
    { number: 1, section_id: "quiz", type: "multiple_choice", prompt_md: "Which layer **mixes** tokens?", options: MC_OPTIONS, matching: null, parts: null, points: 1, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c1", "ghost-chunk"] },
    { number: 2, section_id: "quiz", type: "true_false", prompt_md: "Attention weights in a row sum to one.", options: [{ label: "True", text_md: "True" }, { label: "False", text_md: "False" }], matching: null, parts: null, points: 1, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c2"] },
    { number: 3, section_id: "quiz", type: "short_answer", prompt_md: "Explain why the scores are scaled.", options: null, matching: null, parts: null, points: 2, answer_space: { kind: "lines", lines: 4 }, topic_id: "t1", source_chunk_ids: ["c1", "c2"] },
    { number: 4, section_id: "quiz", type: "fill_in", prompt_md: "Scores are divided by the square root of the ___ dimension.", options: null, matching: null, parts: null, points: 1, answer_space: { kind: "blank", lines: 1 }, topic_id: "t1", source_chunk_ids: ["c1"] },
    { number: 5, section_id: "quiz", type: "numeric", prompt_md: "How many heads does the base model use?", options: null, matching: null, parts: null, points: 1, answer_space: { kind: "box", lines: 1 }, topic_id: "t1", source_chunk_ids: ["c2"] },
    { number: 6, section_id: "quiz", type: "multiple_choice", prompt_md: "Which layer turns scores into weights?", options: MC_OPTIONS, matching: null, parts: null, points: 1, answer_space: { kind: "mark_option", lines: 0 }, topic_id: "t1", source_chunk_ids: ["c1"] },
  ],
});

export const SENTINEL_ACCEPTED = "SENTINELACCEPTED";

const entry = (number: number, answer: AnswerKey["entries"][number]["answer"], rubric: AnswerKey["entries"][number]["rubric"] = null) => ({
  number,
  answer,
  reference_solution_md: `${SENTINEL_REFSOL}-${number} explained.`,
  rubric,
  common_mistakes: [`${SENTINEL_MISTAKE}-${number}`],
});

export const VIEW_KEY: AnswerKey = AnswerKeySchema.parse({
  schema_version: 1,
  exam_id: VIEW_EXAM.id,
  entries: [
    entry(1, { kind: "option", label: "B" }),
    entry(2, { kind: "option", label: "True" }),
    entry(3, { kind: "open" }, { kind: "steps", steps: [{ description: `${SENTINEL_RUBRIC}-variance`, points: 2, part: null }] }),
    entry(4, { kind: "accepted", answers: [SENTINEL_ACCEPTED, "key size"], case_sensitive: false }),
    entry(5, { kind: "numeric", value: 8, tolerance: 0, unit: null }),
    entry(6, { kind: "option", label: "C" }),
  ],
});

/** A one-question report, for store round trips. */
export function tinyReport(examId = "ex-store", attemptId = "a1", points = 1): GradeReport {
  return {
    schema_version: 1,
    exam_id: examId,
    attempt_id: attemptId,
    questions: [{ number: 1, type: "multiple_choice", topic_id: "t1", points, max_points: 1, graded_by: "code", criteria: [], feedback: "", correct_solution_md: "", confidence: 1 }],
    total_points: points,
    max_points: 1,
    by_topic: [{ key: "t1", points, max_points: 1 }],
    by_type: [{ key: "multiple_choice", points, max_points: 1 }],
    time_used_minutes: null,
    minutes_late: 0,
  };
}
