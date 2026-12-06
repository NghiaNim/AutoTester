import path from "node:path";
import { z } from "zod";
import { docxParagraphs } from "@/lib/extract/office";
import { readPdfPages } from "@/lib/extract/pdf-pages";
import type { PipelineDeps } from "@/lib/pipeline";
import { loadPrompt } from "@/lib/prompts/load";
import { tagged } from "./tagged";
import { withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import type { RenderedExam, StyleProfile } from "@/lib/schemas";
import type { Browser } from "puppeteer-core";
import { Result, ok } from "@/lib/utils/result";
import { Pack, loadFile } from "./packs";
import { printedText } from "./print-checks";
import { Measure, need } from "./types";

export const STYLE_DIMENSIONS = ["wording", "stem_length", "difficulty", "construction", "formatting", "same_author"] as const;
export type StyleDimension = (typeof STYLE_DIMENSIONS)[number];

const score = z.number().int().min(1).max(5);
export const StyleScoresSchema = z.object({
  wording: score,
  stem_length: score,
  difficulty: score,
  construction: score,
  formatting: score,
  same_author: score,
});
export type StyleScores = z.infer<typeof StyleScoresSchema>;

export const MIN_COMPARISONS = 40;
export const MIN_CEILING_FLOOR_GAP = 1.5;
export const MAX_OVERALL_GAP = 0.5;
export const MAX_DIMENSION_GAP = 1.0;

type Sample = Pack["manifest"]["samples"][number];

/** The text of one sample file. A DOCX is read directly; a PDF goes through the page reader (a paid call, cached afterwards). */
export async function sampleText(pack: Pack, sample: Sample, deps: PipelineDeps): Promise<Result<string>> {
  const file = await loadFile(path.join(pack.dir, sample.file));
  if (/\.docx$/i.test(sample.file)) return ok((await docxParagraphs(file.bytes)).join("\n"));
  const pages = await readPdfPages(file, deps);
  if (pages.error !== null) return pages;
  return ok(pages.data.map((p) => p.text).join("\n\n"));
}

/**
 * The generated test as a student sees it: the printed pages' visible text in reading order (title, general instructions,
 * section headers, point marks, stems, options, parts, page numbers), the same text E7 reads. Only the exam id in the
 * page footer, which is machine identification, is blanked. Nothing is stripped from the real samples.
 *
 * App-only text removed from the judge's copy, because the app adds it and a teacher's test never carries it:
 * - the exam id in the footer (machine identification);
 * - the "General knowledge, not your materials" notice, which the header prints when `general_knowledge` is set
 *   (topic-list exams), so it would mark the generated test as generated.
 * "Page n of N" and the time/total line stay: real tests carry the same kind of text.
 */
export async function examText(exam: RenderedExam, layout: StyleProfile["layout"], browser: Browser): Promise<string> {
  const anonymous = { ...exam, id: "", general_knowledge: false };
  const html = examHtml(anonymous, layout, { pages: pagesFromManifest(anonymous, exam.layout_manifest), qr: [] });
  return printedText(html, browser);
}

type PrintExam = (exam: RenderedExam, layout: StyleProfile["layout"]) => Promise<string>;

const printWithChrome: PrintExam = async (exam, layout) => need(await withChrome((browser) => examText(exam, layout, browser)), "printing the generated test for the style judge");

/** Scores a candidate test against two tests by the same author. The judge sees only "Test A/B/C". */
export async function judgeStyle(candidate: string, anchors: [string, string], deps: PipelineDeps): Promise<StyleScores> {
  const prompt = await loadPrompt("judge-style", 2);
  const text = [tagged("test", candidate, { label: "A" }), tagged("test", anchors[0], { label: "B" }), tagged("test", anchors[1], { label: "C" })].join("\n\n");
  const result = await deps.llm.structured({
    role: "judge",
    model: deps.models.judge.model,
    temperature: deps.models.judge.temperature,
    system: prompt.text,
    user: [{ type: "text", text }],
    schema: StyleScoresSchema,
    schema_name: "style_scores",
    prompt_version: prompt.version,
  });
  return need(result, "style judge").value;
}

export const overall = (s: StyleScores): number => STYLE_DIMENSIONS.reduce((n, d) => n + s[d], 0) / STYLE_DIMENSIONS.length;
export const mean = (xs: number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
export const meanOverall = (list: StyleScores[]): number => mean(list.map(overall));
export const dimensionMean = (list: StyleScores[], d: StyleDimension): number => mean(list.map((s) => s[d]));

export type StyleRun = { ceiling: StyleScores[]; floor: StyleScores[]; generated: StyleScores[] };

const f = (n: number) => (Number.isNaN(n) ? "n/a" : n.toFixed(2));

/** The judge check (ceiling minus floor), then, only when it passes, the three generated-versus-ceiling measures. */
export function styleMeasures(run: StyleRun, minPacks: { packs: number }): { measures: Measure[]; failures: string[]; checkPassed: boolean } {
  const failures: string[] = [];
  const ceiling = meanOverall(run.ceiling);
  const floor = meanOverall(run.floor);
  const haveFloor = run.floor.length > 0 && run.ceiling.length > 0;
  if (!haveFloor) failures.push(minPacks.packs < 2 ? "judge check cannot run: a floor needs a second pack (a sample from another pack), and this run has one" : "judge check has no ceiling or floor comparisons");
  const gap = ceiling - floor;
  // Rounded so that a gap of exactly 1.5 is not lost to floating point.
  const checkPass = haveFloor && Math.round(gap * 1e9) / 1e9 >= MIN_CEILING_FLOOR_GAP;
  const check: Measure = {
    name: `judge check: ceiling mean ${f(ceiling)} (${run.ceiling.length} comparisons, both anchor orders) minus floor mean ${f(floor)} (${run.floor.length} comparisons, both anchor orders)`,
    pass: checkPass,
    value: haveFloor ? f(gap) : "n/a",
    bar: `at least ${MIN_CEILING_FLOOR_GAP}`,
  };
  if (haveFloor && !checkPass) failures.push(`the style judge failed its own check (ceiling minus floor ${f(gap)}, needs ${MIN_CEILING_FLOOR_GAP}), so the generated tests were not scored`);
  if (!checkPass) return { measures: [check], failures, checkPassed: false };

  const generated = meanOverall(run.generated);
  const overallGap = Math.abs(generated - ceiling);
  const overallOk = run.generated.length > 0 && overallGap <= MAX_OVERALL_GAP + 1e-9;
  if (!overallOk) failures.push(`generated mean ${f(generated)} is ${f(overallGap)} from the ceiling ${f(ceiling)} (allowed ${MAX_OVERALL_GAP})`);
  const rows = STYLE_DIMENSIONS.map((d) => ({ d, ceiling: dimensionMean(run.ceiling, d), generated: dimensionMean(run.generated, d) }));
  const low = rows.filter((r) => !(r.ceiling - r.generated <= MAX_DIMENSION_GAP + 1e-9));
  for (const r of low) failures.push(`${r.d}: generated mean ${f(r.generated)} is ${f(r.ceiling - r.generated)} below its ceiling ${f(r.ceiling)}`);
  const dimensions: Measure = {
    name: `no dimension's generated mean more than ${MAX_DIMENSION_GAP.toFixed(1)} below its ceiling (${rows.map((r) => `${r.d} ${f(r.generated)} vs ${f(r.ceiling)}`).join("; ")})`,
    pass: run.generated.length > 0 && low.length === 0,
    value: low.length === 0 ? "none below" : low.map((r) => r.d).join(", "),
    bar: `no more than ${MAX_DIMENSION_GAP.toFixed(1)} below`,
  };
  const count = run.generated.length;
  if (count < MIN_COMPARISONS) failures.push(`only ${count} generated comparisons; at least ${MIN_COMPARISONS} are needed`);
  return {
    measures: [
      check,
      { name: `generated mean ${f(generated)} against ceiling mean ${f(ceiling)}`, pass: overallOk, value: f(overallGap), bar: `within ${MAX_OVERALL_GAP}` },
      dimensions,
      { name: "generated comparisons (each exam against its pack's anchors, in both anchor orders)", pass: count >= MIN_COMPARISONS, value: String(count), bar: `at least ${MIN_COMPARISONS}` },
    ],
    failures,
    checkPassed: true,
  };
}

type Entry = { pack: Pack; exam: RenderedExam; style: Pick<StyleProfile, "layout"> };

const byId = (a: Pack, b: Pack) => a.manifest.id.localeCompare(b.manifest.id);

/**
 * Judges the ceiling and floor, and (only when the judge check passes) every exam-set entry against its pack's anchors in both orders.
 * The floor for a pack is the next pack's held-back sample (packs in id order, wrapping); `readSample` is injectable for tests.
 */
export async function judgeStyleRun(
  packs: Pack[],
  entries: Entry[],
  deps: PipelineDeps,
  readSample: (pack: Pack, sample: Sample, deps: PipelineDeps) => Promise<Result<string>> = sampleText,
  print: PrintExam = printWithChrome,
): Promise<{ run: StyleRun; measures: Measure[]; failures: string[] }> {
  const ordered = [...packs].sort(byId);
  const cache = new Map<string, string>();
  const text = async (pack: Pack, sample: Sample) => {
    const key = `${pack.manifest.id}/${sample.file}`;
    if (!cache.has(key)) cache.set(key, need(await readSample(pack, sample, deps), `reading a sample of ${pack.manifest.id}`));
    return cache.get(key)!;
  };
  const anchorsOf = async (pack: Pack): Promise<[string, string]> => {
    const anchors = pack.manifest.samples.filter((s) => !s.held_back);
    return [await text(pack, anchors[0]!), await text(pack, anchors[1]!)];
  };
  const heldBack = (pack: Pack) => pack.manifest.samples.find((s) => s.held_back)!;

  // Every band is scored with the anchors in both orders, so position bias weighs the same on all three.
  const bothOrders = async (candidate: string, [a, b]: [string, string]) => [await judgeStyle(candidate, [a, b], deps), await judgeStyle(candidate, [b, a], deps)];

  const run: StyleRun = { ceiling: [], floor: [], generated: [] };
  for (const [i, pack] of ordered.entries()) {
    const anchors = await anchorsOf(pack);
    run.ceiling.push(...(await bothOrders(await text(pack, heldBack(pack)), anchors)));
    if (ordered.length > 1) {
      const other = ordered[(i + 1) % ordered.length]!;
      run.floor.push(...(await bothOrders(await text(other, heldBack(other)), anchors)));
    }
  }
  const first = styleMeasures(run, { packs: ordered.length });
  if (!first.checkPassed) return { run, ...first };

  for (const entry of entries) {
    const [a, b] = await anchorsOf(entry.pack);
    run.generated.push(...(await bothOrders(await print(entry.exam, entry.style.layout), [a, b])));
  }
  return { run, ...styleMeasures(run, { packs: ordered.length }) };
}
