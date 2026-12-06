/**
 * The M1 thin slice as a function: one pack from sample tests to a graded report, every stage checked against
 * its schema. `cli/slice.ts` is the command-line wrapper; tests call this with fake model clients.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { z } from "zod";
import { extractStyle, gradeAttempt, ingestMaterials, planExam, readSubmission, renderExam, writeExam } from "@/lib/pipeline";
import type { PipelineDeps } from "@/lib/pipeline";
import type { LlmClient } from "@/lib/openrouter/client";
import {
  AnswerKeySchema,
  BlueprintSchema,
  ExamSchema,
  GradeReportSchema,
  MaterialSetSchema,
  ReadingSetSchema,
  RenderedExamSchema,
  StyleProfileSchema,
  isObjectiveType,
} from "@/lib/schemas";
import type { Result } from "@/lib/utils/result";
import { loadFile, loadPack } from "./packs";
import { renderFilledPages, simulateResponses } from "./simulate-submission";

export type SliceSummary = {
  seconds: number;
  total_points: number;
  max_points: number;
  objective_points: number;
  expected_objective_points: number;
  objective_matches: boolean;
  regenerated_questions: number;
  page_report: z.infer<typeof ReadingSetSchema>["page_report"];
  model_calls: number;
  cached_calls: number;
  spend_usd: number;
  spend_by_role: unknown;
};

export type SliceFailure = { stage: string; reason: string };

export type SliceOptions = {
  packDir: string;
  out: string;
  deps: PipelineDeps & { llm: LlmClient };
  log: (line: string) => void;
};

export type SliceResult = { code: number; summary: SliceSummary | null; failure: SliceFailure | null };

class StageFailed extends Error {
  constructor(
    readonly stage: string,
    reason: string,
  ) {
    super(reason);
  }
}

export async function runSlice(opts: SliceOptions): Promise<SliceResult> {
  const { packDir, out, deps, log } = opts;
  await mkdir(path.join(out, "pages"), { recursive: true });
  const started = performance.now();

  /** Runs one stage: fails on an error or an output that does not parse, writes `<name>.json`, logs the time. */
  async function stage<T>(name: string, schema: z.ZodType<T>, run: () => Promise<Result<unknown>> | Result<unknown>): Promise<T> {
    const t0 = performance.now();
    const result = await run();
    if (result.error !== null) throw new StageFailed(name, `${result.error} (status ${result.status})`);
    const parsed = schema.safeParse(result.data);
    if (!parsed.success) throw new StageFailed(name, `output does not match its schema: ${parsed.error.message}`);
    await writeFile(path.join(out, `${name}.json`), JSON.stringify(parsed.data, null, 2));
    log(`ok ${name} (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
    return parsed.data;
  }

  try {
    const pack = await loadPack(packDir);
    const samples = await Promise.all(pack.manifest.samples.filter((s) => !s.held_back).map((s) => loadFile(path.join(packDir, s.file))));
    const style = await stage("extractStyle", StyleProfileSchema, () => extractStyle(samples, deps));
    if (pack.manifest.materials.deck === null) throw new Error(`${pack.manifest.id}: the slice needs a pack with a slide deck`);
    const deck = await loadFile(path.join(packDir, pack.manifest.materials.deck));
    const materials = await stage("ingestMaterials", MaterialSetSchema, () => ingestMaterials([{ kind: "file", file: deck }], deps));
    const blueprint = await stage("planExam", BlueprintSchema, () => planExam(style, materials, { version: 1, seed: "slice" }));

    const t0 = performance.now();
    const written = await writeExam(blueprint, { style, materials, avoid: [] }, deps);
    if (written.error !== null) throw new StageFailed("writeExam", `${written.error} (status ${written.status})`);
    const exam = ExamSchema.safeParse(written.data.exam);
    const key = AnswerKeySchema.safeParse(written.data.key);
    if (!exam.success || !key.success) throw new StageFailed("writeExam", `output does not match its schema: ${(exam.error ?? key.error)!.message}`);
    await writeFile(path.join(out, "writeExam.json"), JSON.stringify({ exam: exam.data, regenerated_questions: written.data.regenerated_questions }, null, 2));
    await writeFile(path.join(out, "answerKey.json"), JSON.stringify(key.data, null, 2));
    log(`ok writeExam (${((performance.now() - t0) / 1000).toFixed(1)}s, ${written.data.regenerated_questions} regenerated)`);

    let pdf: Uint8Array | null = null;
    const rendered = await stage("renderExam", RenderedExamSchema, async () => {
      const result = await renderExam(exam.data, style.layout);
      if (result.error !== null) return result;
      pdf = result.data.pdf;
      return { data: result.data.exam, error: null };
    });
    await writeFile(path.join(out, "exam.pdf"), pdf!);

    const simulated = simulateResponses(rendered, key.data);
    await writeFile(path.join(out, "simulated.json"), JSON.stringify(simulated, null, 2));
    const filled = await renderFilledPages(rendered, style.layout, simulated.responses);
    if (filled.error !== null) throw new StageFailed("renderFilledPages", filled.error);
    for (const page of filled.data) await writeFile(path.join(out, "pages", page.name), page.bytes);
    log(`ok renderFilledPages (${filled.data.length} pages)`);

    const readings = await stage("readSubmission", ReadingSetSchema, () => readSubmission(rendered, filled.data, deps, style.layout));
    const report = await stage("gradeAttempt", GradeReportSchema, () =>
      gradeAttempt({ attempt_id: "slice", exam: rendered, key: key.data, readings, pages: filled.data, time_used_minutes: null, minutes_late: 0 }, deps),
    );

    const objective = report.questions.filter((q) => isObjectiveType(q.type)).reduce((sum, q) => sum + q.points, 0);
    const matches = Math.abs(objective - simulated.expected_points) < 1e-9;
    const spend = deps.llm.spend();
    const summary: SliceSummary = {
      seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
      total_points: report.total_points,
      max_points: report.max_points,
      objective_points: objective,
      expected_objective_points: simulated.expected_points,
      objective_matches: matches,
      regenerated_questions: written.data.regenerated_questions,
      page_report: readings.page_report,
      model_calls: spend.calls,
      cached_calls: spend.cached_calls,
      spend_usd: spend.total_usd,
      spend_by_role: spend.by_role,
    };
    await writeFile(path.join(out, "summary.json"), JSON.stringify(summary, null, 2));

    log("");
    log(`total ${report.total_points} / ${report.max_points} points in ${summary.seconds}s`);
    log(`objective questions: graded ${objective}, expected ${simulated.expected_points} → ${matches ? "match" : "MISMATCH"}`);
    log(`model calls ${spend.calls} (${spend.cached_calls} from cache), spend $${spend.total_usd.toFixed(4)}`);
    if (!matches) {
      const wrong = report.questions.filter((q) => isObjectiveType(q.type)).map((q) => {
        const expected = simulated.responses[q.number];
        const reading = readings.readings[q.number - 1]!;
        return { number: q.number, points: q.points, simulated: expected, read: reading.selected_option ?? reading.transcription, state: reading.state };
      });
      log(`per-question detail: ${JSON.stringify(wrong)}`);
      return { code: 1, summary, failure: { stage: "objectiveGrade", reason: "graded objective points differ from the simulated answers" } };
    }
    return { code: 0, summary, failure: null };
  } catch (e) {
    const spend = deps.llm.spend();
    const failure: SliceFailure =
      e instanceof StageFailed ? { stage: e.stage, reason: e.message } : { stage: "unknown", reason: e instanceof Error ? (e.stack ?? e.message) : String(e) };
    log(`FAILED ${failure.stage}: ${failure.reason}`);
    log(`model calls ${spend.calls} (${spend.cached_calls} from cache), spend $${spend.total_usd.toFixed(4)}`);
    return { code: 1, summary: null, failure };
  }
}
