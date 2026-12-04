import type { AnswerKeyEntry, ExamQuestion, Reading } from "@/lib/schemas";

/** Accepted-answer normalization: trim, collapse whitespace, fold case unless the key is case-sensitive. */
export function normalizeAnswer(text: string, caseSensitive: boolean): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

/** The first number written in `text` (sign, decimals, thousands commas, exponent), or null. */
export function firstNumber(text: string): number | null {
  const match = /[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[-+]?\d+)?|[-+−]?\.\d+/i.exec(text);
  if (!match) return null;
  const value = Number(match[0].replace(/−/g, "-").replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * The option label `text` names, written as "B", "b.", "(B)", "B) text" or "Option B";
 * null unless it names exactly one label that is on the paper.
 */
export function matchOptionLabel(text: string, labels: string[]): string | null {
  const strip = (s: string) => s.replace(/^[([]\s*/, "").replace(/\s*[)\].:]?\s*$/, "").toLowerCase();
  // Labels may be printed with punctuation ("A.", "(B)"); "B" still means the option labelled "B.".
  const byKey = new Map(labels.map((l) => [strip(l.trim()), l]));
  const core = text.trim().replace(/^option\s+/i, "");
  const exact = byKey.get(strip(core));
  if (exact) return exact;
  // A label followed by ")", "." or ":" and then the option's text, as in "B) Golgi apparatus".
  const lead = /^\(?([^\s().:,]+)[).:]\s+\S/.exec(core);
  return lead ? (byKey.get(lead[1]!.toLowerCase()) ?? null) : null;
}

/** Whether `value` is within a numeric key's tolerance (plus a hair for floating-point error). */
export function withinTolerance(value: number, key: { value: number; tolerance: number }): boolean {
  return Math.abs(value - key.value) <= key.tolerance + 1e-9 * Math.max(1, Math.abs(key.value));
}

const NO_ANSWER = "No answer was read.";

/** Matching pairs written as "1 – A", "1-A", "1: A" or "1 → A", one per line or separated by commas or semicolons. */
function parsePairs(text: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const item of text.split(/[\n,;]+/)) {
    const match = /^\s*\(?([^\s()]+?)\)?\s*(?:->|→|–|—|-|:|=)\s*\(?([^\s()]+?)\)?\s*$/.exec(item);
    if (match && !pairs.has(match[1]!.toLowerCase())) pairs.set(match[1]!.toLowerCase(), match[2]!.toLowerCase());
  }
  return pairs;
}

/**
 * Grades an objective question in code. A blank or unreadable answer earns nothing; an option must be the keyed
 * label; a number must fall within the tolerance; text must match an accepted answer; matching earns per correct pair.
 */
export function gradeObjective(question: ExamQuestion, entry: AnswerKeyEntry, reading: Reading): { points: number; feedback: string; confidence: number } {
  const confidence = reading.confidence;
  if (reading.state !== "answered") return { points: 0, feedback: NO_ANSWER, confidence };
  const full = question.points;
  const text = reading.transcription ?? reading.selected_option ?? "";
  const answer = entry.answer;
  switch (answer.kind) {
    case "option": {
      const chosen = reading.selected_option;
      return chosen === answer.label
        ? { points: full, feedback: "Correct.", confidence }
        : { points: 0, feedback: `The answer read was ${chosen ?? "no option"}; the correct answer is ${answer.label}.`, confidence };
    }
    case "numeric": {
      const value = firstNumber(text);
      const unit = answer.unit ? ` ${answer.unit}` : "";
      const right = `${answer.value}${unit}${answer.tolerance > 0 ? ` (± ${answer.tolerance})` : ""}`;
      if (value === null) return { points: 0, feedback: `No number was found in the answer; the correct answer is ${right}.`, confidence };
      return withinTolerance(value, answer) ? { points: full, feedback: "Correct.", confidence } : { points: 0, feedback: `The answer read was ${value}; the correct answer is ${right}.`, confidence };
    }
    case "accepted": {
      const given = normalizeAnswer(text, answer.case_sensitive);
      const right = answer.answers.some((a) => normalizeAnswer(a, answer.case_sensitive) === given);
      return right ? { points: full, feedback: "Correct.", confidence } : { points: 0, feedback: `The correct answer is ${answer.answers[0]}.`, confidence };
    }
    case "matching": {
      const given = parsePairs(text);
      const correct = answer.pairs.filter((p) => given.get(p.left.toLowerCase()) === p.right.toLowerCase()).length;
      return { points: (full * correct) / answer.pairs.length, feedback: `${correct} of ${answer.pairs.length} pairs are correct.`, confidence };
    }
    default:
      return { points: 0, feedback: "This question is graded against its rubric, not in code.", confidence: 0 };
  }
}
