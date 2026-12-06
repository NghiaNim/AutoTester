import { styleSectionPointsSum } from "@/lib/schemas";
import type { Exam, StyleProfile } from "@/lib/schemas";
import { entryLabel } from "../lib/exam-set";
import { examWordCount } from "../lib/exam-text";
import { EvalDef, every } from "../lib/types";

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

const describeParts = (parts: { label: string; points: number }[] | null) =>
  parts === null ? "" : parts.map((p) => `${p.label}:${p.points}`).join(",");

/** Section order, then each slot's type, points and parts, then the total, all against the profile. */
export function structureProblems(style: StyleProfile, exam: Pick<Exam, "sections" | "questions" | "total_points">): string[] {
  const problems: string[] = [];
  const wantOrder = style.sections.map((s) => s.id).join(" > ");
  const gotOrder = exam.sections.map((s) => s.id).join(" > ");
  if (wantOrder !== gotOrder) problems.push(`section order: expected ${wantOrder}, got ${gotOrder}`);

  for (const section of style.sections) {
    const questions = exam.questions.filter((q) => q.section_id === section.id);
    if (questions.length !== section.questions.length) {
      problems.push(`section ${section.id}: expected ${section.questions.length} questions, got ${questions.length}`);
    }
    section.questions.forEach((slot, i) => {
      const q = questions[i];
      if (!q) return;
      const where = `section ${section.id} question ${i + 1}`;
      if (q.type !== slot.type) problems.push(`${where}: ${q.type} is not ${slot.type}`);
      const wantParts = describeParts(slot.parts);
      const gotParts = describeParts(q.parts);
      if (wantParts !== gotParts) problems.push(`${where}: parts expected [${wantParts}], got [${gotParts}]`);
    });
    const wantPoints = section.questions.map((q) => q.points).join(",");
    const gotPoints = questions.map((q) => q.points).join(",");
    if (wantPoints !== gotPoints) problems.push(`section ${section.id}: points expected [${wantPoints}], got [${gotPoints}]`);
  }

  const numbers = exam.questions.map((q) => q.section_id);
  const firstSeen = [...new Set(numbers)].join(" > ");
  if (firstSeen !== wantOrder) problems.push(`questions are not grouped in section order (${firstSeen})`);

  const wantTotal = styleSectionPointsSum(style);
  if (exam.total_points !== wantTotal) problems.push(`total points: expected ${wantTotal}, got ${exam.total_points}`);
  return problems;
}

export function pagesWithinBar(samplePages: number, examPages: number): boolean {
  return Math.abs(examPages - samplePages) <= Math.max(1, 0.15 * samplePages);
}

export function wordsWithinBar(sampleWords: number, examWords: number): boolean {
  return Math.abs(examWords - sampleWords) <= 0.2 * sampleWords;
}

export const e03: EvalDef = {
  id: "E3",
  title: "Structure and length",
  kind: "gate",
  milestone: "M3",
  measure: "Generated exam against the profile, two generations per pack per material form.",
  bar: "Every exam: sections, order, count per type and total points exact. Page count within one page or 15% of the samples, whichever is larger. Word count within 20%.",

  async run(ctx) {
    const { entries, failed } = await ctx.examSet();
    // A test that could not be generated fails every check.
    const failures: string[] = failed.map((f) => `${entryLabel(f)}: not generated (${f.stage} failed: ${f.error})`);
    const total = entries.length + failed.length;
    let structureOk = 0;
    let pagesOk = 0;
    let wordsOk = 0;

    for (const entry of entries) {
      const label = `${entry.pack.manifest.id}/${entry.form}/v${entry.generation}`;
      const problems = structureProblems(entry.style, entry.exam);
      if (problems.length === 0) structureOk += 1;
      failures.push(...problems.map((p) => `${label}: ${p}`));

      const samplePages = mean(entry.pack.manifest.samples.map((s) => s.pages));
      const examPages = entry.exam.layout_manifest.page_count;
      if (pagesWithinBar(samplePages, examPages)) pagesOk += 1;
      else failures.push(`${label}: ${examPages} pages against a sample mean of ${samplePages.toFixed(1)}`);

      const sampleWords = mean(entry.pack.manifest.samples.map((s) => s.words));
      const examWords = examWordCount(entry.exam);
      if (wordsWithinBar(sampleWords, examWords)) wordsOk += 1;
      else failures.push(`${label}: ${examWords} words against a sample mean of ${sampleWords.toFixed(0)}`);
    }

    return {
      measures: [
        every("exams with sections, order, counts and points exact", structureOk, total),
        every("exams within the page-count bar", pagesOk, total),
        every("exams within 20% of the sample word count", wordsOk, total),
      ],
      failures,
    };
  },
};
