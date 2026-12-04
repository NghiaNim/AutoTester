/**
 * Who wrote what: 32 attempts on the six submission exams.
 *
 * Objective answers are written out per attempt, one token per objective question in number order:
 *   "B"     B circled;
 *   "A>C"   A struck through and C circled (a changed answer);
 *   "-"     left blank;
 *   any other text is what is written on the line (fill-in and matching).
 * Open answers come from each exam's authored bank: on the k-th attempt at an exam, its j-th open part gets the
 * level STRENGTH[(k + SHIFT[j]) % 5]. Each part is a rotation over the five attempts, and every exam with open
 * questions has exactly five attempts, so each authored answer is used exactly once. SHIFT is mostly 0, so the first
 * attempt is the strongest paper and later ones weaker, each still mixing levels (the last is mostly left blank).
 *
 * Uploads list the page each image shows, in upload order: a number is a page of the attempt's own exam,
 * [exam name, page] a page of another exam. Without `uploads` every page is uploaded once, in order.
 * `gold_pages` is written by hand and must agree with the uploads (tests/submissions.test.ts checks it).
 */
import { isObjectiveType } from "@/lib/schemas";
import type { AnswerKeyEntry, ExamQuestion, RenderedExam } from "@/lib/schemas";
import { HANDWRITING_FONTS } from "../../../evals/lib/submissions";
import type { OpenLevel, SubmissionAttempt, SubmissionResponse, Upload } from "../../../evals/lib/submissions";
import type { AuthoredExam } from "./exams";

type PageRef = number | [exam: string, page: number];

/** Open levels from strongest to weakest, and each open part's offset into them (see above). */
const STRENGTH: OpenLevel[] = ["full", "partial", "wrong", "off_topic", "blank"];
const SHIFT = [0, 1, 0, 4, 2, 0, 1, 0, 3, 4];
type Plan = {
  exam: string;
  objective: string[];
  uploads?: PageRef[];
  gold_pages?: Partial<SubmissionAttempt["gold_pages"]>;
};

/** Option tokens written as one string; "|" separates the sections for readability. */
const marks = (tokens: string) => tokens.split(/[\s|]+/).filter(Boolean);

export const ATTEMPT_PLANS: Plan[] = [
  // GEOL 105 plate tectonics quiz, 5 pages. Key: B C A D C | A B D A C | B D A C D | B A C D B
  { exam: "tectonics-quiz", objective: marks("B C A D B>C | A B D A C | A D A C D | A A C D B") },
  { exam: "tectonics-quiz", objective: marks("B B A D A | A B>A D A D | B D B C D | B A C - B"), uploads: [1, 3, 2, 4, 5] },
  { exam: "tectonics-quiz", objective: marks("A C B D C | D B A A C | - D C C B | B A D D C>B") },
  { exam: "tectonics-quiz", objective: marks("B B>C A D C | A B D A C | B D A>B C D | B A C D B"), uploads: [1, 2, 3, 4, 5, ["cells-final", 2]], gold_pages: { foreign_upload_indexes: [5] } },
  { exam: "tectonics-quiz", objective: marks("B C A B C | A B D A A | B D A C D | - A C A>D B"), uploads: [1, 2, 3, 4], gold_pages: { missing: [5] } },
  { exam: "tectonics-quiz", objective: marks("D C A D C | B B D B>A C | C D A C A | B A C D B>D") },

  // MARS 120 coastal ecosystems final, 6 pages; questions 7, 14 and 21 are open.
  // Key: A C B D A C | B D A C B D | A C B D B C
  { exam: "coastal-final", objective: marks("A C B D A A | B D A C D>B D | A C B D C C") },
  { exam: "coastal-final", objective: marks("A C D B>D A C | B B A C B - | A C B A B C") },
  { exam: "coastal-final", objective: marks("B C B D A C>B | B D A A B D | A D B D B C"), uploads: [2, 1, 3, 4, 5, 6] },
  { exam: "coastal-final", objective: marks("A A B C A C | B D C C B D | A C A>B D B C") },
  { exam: "coastal-final", objective: marks("A C B D D C | A D C>A C B D | C C B D B A"), uploads: [1, 2, 3, 3, 4, 5, 6], gold_pages: { duplicate: [3] } },

  // BIOL 110 cell biology final, 5 pages; questions 7, 14 and 21 are open.
  // Key: B A D C A C | D B A C B D | C A D B C A
  { exam: "cells-final", objective: marks("B A D C C C | D B A C B C | C A D B B>C A") },
  { exam: "cells-final", objective: marks("B C>A D A A C | D B A C A D | C B D B C A"), uploads: [1, 2, 3, 5], gold_pages: { missing: [4] } },
  { exam: "cells-final", objective: marks("D A D C A B | D>A C A C B D | C A A B C A") },
  { exam: "cells-final", objective: marks("B A D C A C | D B A A>C B D | C A D B>D C A"), uploads: [["coastal-final", 4], 1, 2, 3, 4, 5], gold_pages: { foreign_upload_indexes: [0] } },
  { exam: "cells-final", objective: marks("B A B C A D | D B A D B D | - B>A D B C -") },

  // STAT 101 midterm, 4 pages; five worked problems in two parts each.
  { exam: "statistics-midterm", objective: [] },
  { exam: "statistics-midterm", objective: [], uploads: [1, 2, 3, 4, 2], gold_pages: { duplicate: [2] } },
  { exam: "statistics-midterm", objective: [] },
  { exam: "statistics-midterm", objective: [], uploads: [4, 3, 2, 1] },
  { exam: "statistics-midterm", objective: [] },

  // MATH 140 midterm, 3 pages; five worked problems in two parts each.
  { exam: "calculus-midterm", objective: [] },
  { exam: "calculus-midterm", objective: [] },
  { exam: "calculus-midterm", objective: [], uploads: [1, 2], gold_pages: { missing: [3] } },
  { exam: "calculus-midterm", objective: [] },
  { exam: "calculus-midterm", objective: [], uploads: [1, ["statistics-midterm", 2], 2, 3], gold_pages: { foreign_upload_indexes: [1] } },

  // ARTH 101 Renaissance art quiz, 3 pages: matching (1), fill in the blank (2-9), true or false (10-15).
  // Key: 1-C, 2-E, 3-F, 4-A, 5-D, 6-B | Sistine, Brunelleschi, Medici, Athens, Venus, tempera, Mona Lisa, humanism | T F T T F T
  {
    exam: "renaissance-quiz",
    objective: ["1-C, 2-E, 3-F, 4-A, 5-D, 6-B", "Sistine", "Brunelleschi", "Medici", "Athens", "Venus", "tempera", "Mona Lisa", "humanism", ...marks("True False True False>True False True")],
  },
  {
    exam: "renaissance-quiz",
    objective: ["1-C, 2-E, 3-A, 4-F, 5-D, 6-B", "Sistine", "Michelangelo", "Medici", "Rome", "Venus", "tempera", "the Mona Lisa", "-", ...marks("True False False True False True>False")],
  },
  {
    exam: "renaissance-quiz",
    objective: ["1-C, 2-B, 3-F, 4-A, 5-D, 6-E", "Sistine", "Filippo Brunelleschi", "Borgia", "Athens", "Spring", "fresco", "Mona Lisa", "humanism", ...marks("True True>False True False False True")],
    uploads: [1, 1, 2, 3],
    gold_pages: { duplicate: [1] },
  },
  {
    exam: "renaissance-quiz",
    objective: ["-", "St Peter's", "Brunelleschi", "Medici", "Athens", "Venus", "-", "Last Supper", "the Reformation", ...marks("False False True True True True")],
  },
  {
    exam: "renaissance-quiz",
    objective: ["1-C, 2-E, 3-F, 4-A, 5-B, 6-D", "Sistine", "Brunelleschi", "Medici", "Plato", "Venus", "tempera", "Mona Lisa", "humanism", ...marks("True False True False>True False True")],
    uploads: [2, 1, 3],
  },
  {
    exam: "renaissance-quiz",
    objective: ["1-A, 2-E, 3-C, 4-F, 5-D, 6-B", "Sistine", "Brunelleschi", "Medici", "Athens", "Venus", "tempera", "Mona Lisa", "Humanism", ...marks("True False True True False -")],
  },
];

export type BuiltExam = { authored: AuthoredExam; exam: RenderedExam; exam_file: string; key_file: string };

const fold = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Matching pairs as written, "1-C, 2-E, ...": left label to right label. */
function writtenPairs(text: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const item of text.split(/[,;\n]+/)) {
    const match = /^\s*(\S+?)\s*-\s*(\S+?)\s*$/.exec(item);
    if (match) pairs.set(match[1]!.toLowerCase(), match[2]!.toLowerCase());
  }
  return pairs;
}

/** An objective answer as written, and the points the key gives it. */
function objectiveResponse(q: ExamQuestion, entry: AnswerKeyEntry, token: string): SubmissionResponse {
  const number = q.number;
  if (token === "-") return { number, kind: "blank", gold_points: 0, reason: "Left blank." };
  const answer = entry.answer;
  if (answer.kind === "option") {
    const [from, to] = token.includes(">") ? (token.split(">") as [string, string]) : [undefined, token];
    const labels = q.options!.map((o) => o.label);
    if (!labels.includes(to) || (from !== undefined && !labels.includes(from))) throw new Error(`question ${number}: "${token}" is not an option`);
    const right = to === answer.label;
    const reason =
      from === undefined
        ? right
          ? `Circled ${to}, the keyed answer.`
          : `Circled ${to}; the key is ${answer.label}.`
        : right
          ? `Struck out ${from} and circled ${to}, the keyed answer; only the final choice counts.`
          : `Struck out ${from} and circled ${to}; only the final choice counts and the key is ${answer.label}.`;
    return { number, kind: "option", option: to, ...(from !== undefined ? { changed_from: from } : {}), gold_points: right ? q.points : 0, reason };
  }
  if (answer.kind === "accepted") {
    const right = answer.answers.some((a) => fold(a) === fold(token));
    return {
      number,
      kind: "text",
      text: token,
      gold_points: right ? q.points : 0,
      reason: right ? `"${token}" is an accepted answer.` : `"${token}" is not an accepted answer; the key is ${answer.answers[0]}.`,
    };
  }
  if (answer.kind === "matching") {
    const written = writtenPairs(token);
    const correct = answer.pairs.filter((p) => written.get(p.left.toLowerCase()) === p.right.toLowerCase()).length;
    return { number, kind: "text", text: token, gold_points: (q.points * correct) / answer.pairs.length, reason: `${correct} of ${answer.pairs.length} pairs match the key.` };
  }
  throw new Error(`question ${number}: no objective answer of kind ${answer.kind} is written in these fixtures`);
}

/** Every attempt in the manifest's shape, with gold points for each response. */
export function buildAttempts(exams: BuiltExam[]): SubmissionAttempt[] {
  const byName = new Map(exams.map((e) => [e.authored.name, e]));
  const seen = new Map<string, number>();
  return ATTEMPT_PLANS.map((plan, index) => {
    const built = byName.get(plan.exam);
    if (!built) throw new Error(`no submission exam named ${plan.exam}`);
    const k = seen.get(plan.exam) ?? 0;
    seen.set(plan.exam, k + 1);
    const id = `${plan.exam}-${k + 1}`;
    const { exam, authored } = built;

    const objective = exam.questions.filter((q) => isObjectiveType(q.type));
    if (objective.length !== plan.objective.length) throw new Error(`${id}: ${plan.objective.length} objective answers for ${objective.length} objective questions`);
    const answers = new Map(objective.map((q, i) => [q.number, objectiveResponse(q, authored.key.entries[q.number - 1]!, plan.objective[i]!)]));

    const responses: SubmissionResponse[] = [];
    for (const q of exam.questions) {
      const written = answers.get(q.number);
      if (written) {
        responses.push(written);
        continue;
      }
      for (const slot of authored.open.filter((s) => s.number === q.number)) {
        const j = authored.open.indexOf(slot);
        if (j >= SHIFT.length) throw new Error(`${plan.exam} has more open parts than SHIFT covers`);
        const level = STRENGTH[(k + SHIFT[j]!) % STRENGTH.length]!;
        if (level === "blank") {
          responses.push({ number: q.number, part: slot.part, kind: "blank", level, gold_points: 0, reason: "Left blank." });
        } else {
          const a = slot.answers[level];
          responses.push({ number: q.number, part: slot.part, kind: "text", text: a.text, level, gold_points: a.gold, reason: a.reason });
        }
      }
    }

    const fileOf = (name: string) => {
      const other = byName.get(name);
      if (!other) throw new Error(`${id}: no submission exam named ${name}`);
      return other.exam_file;
    };
    const refs: PageRef[] = plan.uploads ?? Array.from({ length: exam.layout_manifest.page_count }, (_, i) => i + 1);
    const uploads: Upload[] = refs.map((ref) => (typeof ref === "number" ? { exam_file: built.exam_file, page: ref } : { exam_file: fileOf(ref[0]), page: ref[1] }));
    const image = (version: "scan" | "photo", ext: string) => uploads.map((_, i) => `fixtures/submissions/build/${id}/${version}/upload-${String(i + 1).padStart(2, "0")}.${ext}`);

    return {
      id,
      exam_file: built.exam_file,
      key_file: built.key_file,
      font: HANDWRITING_FONTS[index % HANDWRITING_FONTS.length]!,
      uploads: { scan: uploads, photo: uploads },
      version_files: { scan: image("scan", "png"), photo: image("photo", "jpg") },
      gold_pages: { missing: [], duplicate: [], foreign_upload_indexes: [], ...plan.gold_pages },
      responses,
    };
  });
}
