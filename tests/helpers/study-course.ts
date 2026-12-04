import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { StudyIo } from "@/lib/study/commands";
import { fakeDeps, fakeLlm } from "./fake-llm";
import type { FakeReply } from "./fake-llm";
import { makePdf } from "./make-pdf";

export const COURSE_NAME = "intro-course";
export const SAMPLES = ["2024-final.pdf", "2025-midterm.pdf"];
export const MATERIALS = ["week1-slides.pdf", "week2-slides.pdf"];

/** A block of 8 or more words that a past-question reader should keep, and a short one it should drop. */
export const pastBlock = (file: string) => `Past question from ${file.replace(/\.pdf$/, "")}: explain briefly why the frobnicator converges when the step size shrinks.`;
export const SHORT_BLOCK = "Name and student number";

/** Pseudo-words, so no two fake questions share content words. */
const SYLLABLES = ["ka", "lo", "mi", "ne", "su", "ta", "vo", "ri", "pe", "zu", "ba", "do"];
const word = (n: number) => [0, 1, 2].map((i) => SYLLABLES[Math.floor(n / SYLLABLES.length ** i) % SYLLABLES.length]).join("") + "x";

const mc = { type: "multiple_choice", points: 2, parts: null };
const shortAnswer = { type: "short_answer", points: 4, parts: [{ label: "(a)", points: 2 }, { label: "(b)", points: 2 }] };
const section = (id: string, title: string) => ({ id, basis: "topic", title_template: title, instructions: "Answer every question.", questions: [mc, mc, mc, shortAnswer] });

/** A small style: two topic sections of 3 multiple choice questions and 1 short answer with two parts; 20 points, 30 minutes. */
export const FAKE_STYLE = {
  schema_version: 2,
  name: "Fake course style",
  general_instructions: "Write clearly.",
  time_limit: { minutes: 30, provenance: "stated" },
  total_points: { value: 20, provenance: "stated" },
  sections: [section("s1", "Concepts"), section("s2", "Applications")],
  question_types: [
    { question_type: "multiple_choice", stem_words: { min: 4, max: 20 }, options: { count: 4, labels: ["A", "B", "C", "D"] }, sub_parts: null, answer_space: { kind: "mark_option", lines: 0 }, show_work: false },
    { question_type: "short_answer", stem_words: { min: 6, max: 40 }, options: null, sub_parts: { pattern: "(a), (b)", typical_count: 2 }, answer_space: { kind: "lines", lines: 6 }, show_work: true },
  ],
  difficulty_mix: { recall: 0.5, apply: 0.3, analyze: 0.2 },
  voice_notes: ["Stems are short and direct."],
  exemplars: [{ question_type: "multiple_choice", text: "Which gadget spins fastest?\nA. Red\nB. Blue\nC. Green\nD. Grey", never_copy: true }],
  layout: { paper_size: "letter", columns: 1, numbering: "continuous", number_format: "1.", points_placement: "section_header", part_points: "with_parts" },
  not_reproduced: [],
  disagreements: [],
  source_samples: [],
};

export type StudyControl = {
  /** While true, the writer's short answer for the "Applications" section (question 8) never has a rubric, so it fails its code check. */
  failApplicationsShortAnswer: boolean;
  /** Every multiple choice question the writer returned, by the correct option the request asked for. */
  mcByTarget: Record<string, object>;
  /** When set, the writer's next multiple choice question with this target is a word-for-word copy of the recorded one (once). */
  replayTarget: string | null;
};

const textOfParts = (request: { user: { type: string; text?: string }[] }) => request.user.map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n");

/** A scripted fake model for every stage prep, exam and key use. Never sees a key; the solver reads the writer's marked option. */
export function studyLlm(extra: Record<string, FakeReply> = {}) {
  const control: StudyControl = { failApplicationsShortAnswer: false, mcByTarget: {}, replayTarget: null };
  let written = 0;
  const llm = fakeLlm({
    pdf_pages: (request) => {
      const text = textOfParts(request);
      const [, file = "", count = "1"] = /File (\S+), pages \d+ to \d+: this file has (\d+) page/.exec(text) ?? [];
      const pages = Array.from({ length: Number(count) }, (_, i) => {
        const marker = file.includes("week1") ? "alpha" : file.includes("week2") ? "beta" : "gamma";
        const body = SAMPLES.includes(file)
          ? `${pastBlock(file)}\n\n${SHORT_BLOCK}`
          : `Lecture notes ${marker} part ${i + 1}: the ${marker} method repeatedly halves the interval until the error falls below the chosen tolerance and this section explains why it works.`;
        return { page: i + 1, text: body };
      });
      return { pages };
    },
    style_profile: FAKE_STYLE,
    topic_map: (request) => {
      const lines = [...textOfParts(request).matchAll(/^\[([0-9a-f]{8}-\d+)\] (.*)$/gm)].map((m) => ({ id: m[1]!, text: m[2]! }));
      const halves = (ids: string[]) => [ids.slice(0, 1), ids.slice(1)];
      const [a1 = [], a2 = []] = halves(lines.filter((l) => l.text.includes(" alpha")).map((l) => l.id));
      const [b1 = [], b2 = []] = halves(lines.filter((l) => l.text.includes(" beta")).map((l) => l.id));
      return {
        units: [
          { name: "Foundations", topics: [{ name: "Alpha basics", weight: 1, chunk_ids: a1 }, { name: "Alpha limits", weight: 1, chunk_ids: a2 }] },
          { name: "Applications of the method", topics: [{ name: "Beta basics", weight: 1, chunk_ids: b1 }, { name: "Beta limits", weight: 1, chunk_ids: b2 }] },
        ],
      };
    },
    written_question: (request) => {
      const type = /- Type: (.+)/.exec(request.system)?.[1] ?? "";
      const section = /- Section: (.+)/.exec(request.system)?.[1] ?? "";
      const n = written++;
      const base = 1000 + 20 * n;
      const prompt_md = `Which ${word(base)} ${word(base + 1)} ${word(base + 2)} ${word(base + 3)}?`;
      if (type === "short answer") {
        const failing = control.failApplicationsShortAnswer && section === "Applications";
        const step = (part: string, what: string) => ({ description: `RUBRIC-${n} ${what}`, points: 2, part });
        return {
          prompt_md,
          options: null,
          matching: null,
          parts: [{ label: "(a)", prompt_md: `Explain ${word(base + 5)}.` }, { label: "(b)", prompt_md: `Justify ${word(base + 6)}.` }],
          answer: { kind: "open" },
          reference_solution_md: `REFSOL-${n} for the open question.`,
          rubric: failing ? null : { kind: "steps", steps: [step("(a)", "first"), step("(b)", "second")] },
          common_mistakes: [],
        };
      }
      const target = /correct answer is option ([A-D])/.exec(request.system)?.[1] ?? "A";
      if (control.replayTarget === target && control.mcByTarget[target]) {
        control.replayTarget = null;
        return control.mcByTarget[target]!;
      }
      const fresh = {
        prompt_md,
        options: ["A", "B", "C", "D"].map((label, i) => ({ label, text_md: `${label === target ? "Verum " : ""}${word(base + 4 + i)} ${word(base + 8 + i)}` })),
        matching: null,
        answer: { kind: "option", label: target },
        reference_solution_md: `REFSOL-${n} from the notes.`,
        rubric: null,
        common_mistakes: [],
      };
      control.mcByTarget[target] ??= fresh;
      return fresh;
    },
    solved_question: (request) => ({ answer: /([A-D])\. Verum/.exec(textOfParts(request))?.[1] ?? "?", other_defensible: [], reasoning: "" }),
    solved_open: { answer_md: "A complete answer." },
    open_agreement: { conflicts: [] },
    ...extra,
  });
  return { llm, control };
}

/** A course folder named `intro-course` with two past exams and two decks, all real PDFs, under a fresh temp folder. */
export async function makeCourse(extra: Record<string, string | Uint8Array> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "mts-study-"));
  const dir = path.join(root, COURSE_NAME);
  await mkdir(dir);
  for (const file of [...SAMPLES, ...MATERIALS]) await writeFile(path.join(dir, file), await makePdf(["page one", "page two"]));
  for (const [file, data] of Object.entries(extra)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), data);
  }
  return { dir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

/** The io a command gets in tests: the scripted fake model and a log that collects its lines. */
export function studyIo(extra: Record<string, FakeReply> = {}) {
  const { llm, control } = studyLlm(extra);
  const lines: string[] = [];
  const io: StudyIo = { deps: fakeDeps(llm), log: (line) => lines.push(line) };
  return { io, llm, control, lines };
}
