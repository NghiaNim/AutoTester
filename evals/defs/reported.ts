import { z } from "zod";
import type { PipelineDeps } from "@/lib/pipeline";
import { writeExam } from "@/lib/pipeline";
import { loadPrompt } from "@/lib/prompts/load";
import { tagged } from "../lib/tagged";
import type { Exam, StyleProfile } from "@/lib/schemas";
import { ExamSetEntry, skippedNotes } from "../lib/exam-set";
import { gradeAll, isFlagged, loadScanPages } from "../lib/grading-score";
import type { Graded } from "../lib/grading-score";
import { readAttempts } from "../lib/reading-score";
import { loadSubmissions } from "../lib/submissions";
import { formatRatio, need } from "../lib/types";
import type { EvalContext, EvalDef, Measure } from "../lib/types";
import { needSubmissions } from "./pending";

/**
 * R1 to R5 are reported, not gating: every measure here passes, and the numbers are what matter. The runner marks a
 * `reported` eval "pass" when it has measures and none misses, so a reported eval that cannot run still shows as failed.
 */

/** "Flag anything over five minutes." */
export const FLAG_MS = 5 * 60 * 1000;
const REPORT_BAR = "reported, not gating";

const minutes = (ms: number) => (ms / 60_000).toFixed(1);
const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const usd = (n: number) => `$${n.toFixed(2)}`;

export type TimedRun = { ms: number; questions: number };

/** Model calls a step made and how many came from the call cache. */
export type CacheStat = { calls: number; cached: number };
const cacheNote = (c: CacheStat) => (c.cached > 0 ? `; ${c.cached} of ${c.calls} calls cached — time and spend understated` : "");

function timeMeasure(name: string, runs: TimedRun[], unit: string, cache: CacheStat, note: string): Measure {
  if (runs.length === 0) return { name, pass: true, value: "not measured (0 tests)", bar: REPORT_BAR };
  const over = runs.filter((r) => r.ms > FLAG_MS).length;
  const slowest = runs.reduce((a, b) => (b.ms > a.ms ? b : a));
  const questions = runs.map((r) => r.questions);
  const value = `mean ${minutes(mean(runs.map((r) => r.ms)))} min, slowest ${minutes(slowest.ms)} min (${slowest.questions} questions), ${over}/${runs.length} over 5 min${over > 0 ? " FLAG" : ""}; ${unit} of ${Math.min(...questions)} to ${Math.max(...questions)} questions${note}${cacheNote(cache)}`;
  return { name, pass: true, value, bar: REPORT_BAR };
}

/** R1: time to generate and time to grade, each flagged over five minutes. */
export function generateGradeTimeMeasures(generate: TimedRun[], grade: TimedRun[], cache: { generate: CacheStat; grade: CacheStat } = { generate: { calls: 0, cached: 0 }, grade: { calls: 0, cached: 0 } }): [Measure, Measure] {
  return [
    timeMeasure("R1 time to generate a test", generate, "tests", cache.generate, ""),
    timeMeasure("R1 time to grade a paper", grade, "papers", cache.grade, "; papers graded concurrently"),
  ];
}

export type SpendRun = { usd: number } & CacheStat;

/** R2: mean spend to generate one test plus mean spend to grade one paper (the grading run's total split evenly over its papers). */
export function spendMeasure(generate: SpendRun[], grade: SpendRun & { papers: number }): Measure {
  const name = "R2 spend per generate-and-grade cycle";
  if (generate.length === 0 || grade.papers === 0) return { name, pass: true, value: "not measured (0 tests / 0 papers)", bar: REPORT_BAR };
  const g = mean(generate.map((r) => r.usd));
  const r = grade.usd / grade.papers;
  const cache = { calls: generate.reduce((a, x) => a + x.calls, 0) + grade.calls, cached: generate.reduce((a, x) => a + x.cached, 0) + grade.cached };
  return {
    name,
    pass: true,
    value: `${usd(g + r)} per cycle (${usd(g)} to generate over ${generate.length} tests + ${usd(r)} to grade, the grading run's ${usd(grade.usd)} split evenly over ${grade.papers} papers)${cacheNote(cache)}`,
    bar: REPORT_BAR,
  };
}

/** R3: questions regenerated during verification, over all questions written. */
export function regenerationMeasure(rows: { regenerated: number; questions: number }[]): Measure {
  const num = rows.reduce((a, r) => a + r.regenerated, 0);
  const den = rows.reduce((a, r) => a + r.questions, 0);
  return { name: "R3 questions regenerated during verification", pass: true, value: formatRatio(num, den), bar: REPORT_BAR };
}

/** R4: readings the report sends to review, over all readings. */
export function reviewFlagMeasure(flagged: number, readings: number): Measure {
  return { name: "R4 readings flagged for review (E8 scan readings)", pass: true, value: formatRatio(flagged, readings), bar: REPORT_BAR };
}

export type PreferenceVerdict = "full" | "ablation";

/** R5: verdicts that favour the full pipeline, over all verdicts. */
export function preferenceMeasure(verdicts: PreferenceVerdict[]): Measure {
  return {
    name: "R5 judge prefers the full pipeline over the same blueprint without style exemplars",
    pass: true,
    value: formatRatio(verdicts.filter((v) => v === "full").length, verdicts.length),
    bar: `${REPORT_BAR}; should be well above half`,
  };
}

/** Agreement between the two orders of each pair: a pair agrees when both orders pick the same version. The judge's own check. */
export function consistencyMeasure(pairs: PreferenceVerdict[][]): Measure {
  const agree = pairs.filter((p) => p[0] === p[1]).length;
  return { name: "R5 judge position consistency (both orders pick the same version)", pass: true, value: formatRatio(agree, pairs.length), bar: REPORT_BAR };
}

/** The style with no exemplars; the original is left as it is. */
export const withoutExemplars = (style: StyleProfile): StyleProfile => ({ ...style, exemplars: [] });

export const PreferenceSchema = z.object({ preferred: z.enum(["A", "B"]), reason: z.string() });

/** The judge sees the pair in both orders, so a judge that always favours one position prefers neither version. */
export async function judgePreference(full: string, ablation: string, deps: PipelineDeps): Promise<PreferenceVerdict[]> {
  const prompt = await loadPrompt("judge-preference", 2);
  const verdicts: PreferenceVerdict[] = [];
  for (const fullFirst of [true, false]) {
    const [a, b] = fullFirst ? [full, ablation] : [ablation, full];
    const result = await deps.llm.structured({
      role: "judge",
      model: deps.models.judge.model,
      temperature: deps.models.judge.temperature,
      system: prompt.text,
      user: [{ type: "text", text: `${tagged("test", a, { label: "A" })}\n\n${tagged("test", b, { label: "B" })}` }],
      schema: PreferenceSchema,
      schema_name: "preference_verdict",
      prompt_version: prompt.version,
    });
    const value = need(result, "judge preference").value;
    verdicts.push((value.preferred === "A") === fullFirst ? "full" : "ablation");
  }
  return verdicts;
}

/** The test as a reader sees it, in plain text. */
export function examPlainText(exam: Pick<Exam, "sections" | "questions">): string {
  const lines: string[] = [];
  for (const section of exam.sections) {
    lines.push(`## ${section.title}`, section.instructions, "");
    for (const q of exam.questions.filter((x) => x.section_id === section.id)) {
      lines.push(`${q.number}. (${q.points}) ${q.prompt_md}`);
      for (const o of q.options ?? []) lines.push(`   ${o.label}. ${o.text_md}`);
      for (const p of q.parts ?? []) lines.push(`   ${p.label} ${p.prompt_md}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

/* ---------- running ---------- */

type GradeRun = { graded: Graded[]; spend_usd: number; calls: number; cached_calls: number };
const gradeRuns = new WeakMap<EvalContext, Promise<GradeRun>>();

/** Grades the gold-read scans once per run; R1 and R2 share it. */
function gradeRun(ctx: EvalContext): Promise<GradeRun> {
  let run = gradeRuns.get(ctx);
  if (!run) {
    run = (async () => {
      await needSubmissions(ctx);
      const submissions = await loadSubmissions(ctx.root);
      const pages = await loadScanPages(submissions);
      const before = ctx.deps.llm.spend();
      const graded = await gradeAll(submissions, pages, ctx.deps);
      const after = ctx.deps.llm.spend();
      return { graded, spend_usd: after.total_usd - before.total_usd, calls: after.calls - before.calls, cached_calls: after.cached_calls - before.cached_calls };
    })();
    gradeRuns.set(ctx, run);
  }
  return run;
}

const gradeTimes = (run: GradeRun): TimedRun[] => run.graded.map((g) => ({ ms: g.ms ?? 0, questions: g.exam.questions.length }));
const generateTimes = (entries: ExamSetEntry[]): TimedRun[] => entries.map((e) => ({ ms: e.generate_ms, questions: e.exam.questions.length }));

const reportedDef = (id: string, title: string, measure: string, run: EvalDef["run"]): EvalDef => ({ id, title, kind: "reported", milestone: "M3-M5", measure, bar: REPORT_BAR, run });

export const reported: EvalDef[] = [
  reportedDef("R1", "Time to generate and grade", "Time to generate and time to grade a 40-question test. Flag anything over five minutes.", async (ctx) => {
    const set = await ctx.examSet();
    const entries = set.entries;
    const grade = await gradeRun(ctx);
    return { measures: generateGradeTimeMeasures(generateTimes(entries), gradeTimes(grade), {
      generate: { calls: sum(entries.map((e) => e.calls)), cached: sum(entries.map((e) => e.cached_calls)) },
      grade: { calls: grade.calls, cached: grade.cached_calls },
    }), failures: skippedNotes(set) };
  }),
  reportedDef("R2", "Spend per cycle", "Spend per generate-and-grade cycle.", async (ctx) => {
    const set = await ctx.examSet();
    const grade = await gradeRun(ctx);
    return { measures: [
        spendMeasure(
          set.entries.map((e) => ({ usd: e.spend_usd, calls: e.calls, cached: e.cached_calls })),
          { usd: grade.spend_usd, calls: grade.calls, cached: grade.cached_calls, papers: grade.graded.length },
        ),
      ], failures: skippedNotes(set) };
  }),
  reportedDef("R3", "Regeneration share", "Share of questions regenerated during verification.", async (ctx) => {
    const set = await ctx.examSet();
    return { measures: [regenerationMeasure(set.entries.map((e) => ({ regenerated: e.regenerated_questions, questions: e.exam.questions.length })))], failures: skippedNotes(set) };
  }),
  reportedDef("R4", "Review-flag rate", "Share of readings sent to review.", async (ctx) => {
    await needSubmissions(ctx);
    const submissions = await loadSubmissions(ctx.root);
    const readings = await readAttempts(submissions, "scan", ctx.deps);
    const all = [...readings.values()].flatMap((set) => set.readings);
    return { measures: [reviewFlagMeasure(all.filter(isFlagged).length, all.length)], failures: [] };
  }),
  reportedDef("R5", "Exemplar ablation", "How often a judge prefers the full pipeline over the same blueprint written without style exemplars.", async (ctx) => {
    // Each pack and form's first generation: the test written with no earlier version to avoid, so the only difference is the exemplars.
    const set = await ctx.examSet();
    const entries = set.entries.filter((e) => e.generation === 1);
    const pairs: PreferenceVerdict[][] = [];
    for (const entry of entries) {
      const written = need(await writeExam(entry.blueprint, { style: withoutExemplars(entry.style), materials: entry.materials, avoid: [] }, ctx.deps), "writeExam without exemplars");
      pairs.push(await judgePreference(examPlainText(entry.exam), examPlainText(written.exam), ctx.deps));
    }
    return { measures: [preferenceMeasure(pairs.flat()), consistencyMeasure(pairs)], failures: skippedNotes({ entries, failed: set.failed.filter((f) => f.generation === 1) }) };
  }),
];
