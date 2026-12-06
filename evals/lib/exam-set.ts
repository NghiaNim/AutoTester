import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AnswerKey, Blueprint, MaterialSet, RenderedExam, StyleProfile } from "@/lib/schemas";
import {
  AvoidText,
  MaterialInput,
  NOT_IMPLEMENTED_STATUS,
  PipelineDeps,
  avoidFromQuestion,
  extractStyle,
  ingestMaterials,
  planExam,
  renderExam,
  writeExam,
} from "@/lib/pipeline";
import { startFixtureServer } from "./fixture-server";
import { Pack, loadFile } from "./packs";
import { Blocked, need } from "./types";

export const MATERIAL_FORMS = ["deck", "web", "topic_list", "pdf_deck"] as const;
export type MaterialForm = (typeof MATERIAL_FORMS)[number];

export const GENERATIONS_PER_FORM = 2;

export type ExamSetEntry = {
  pack: Pack;
  form: MaterialForm;
  generation: number;
  style: StyleProfile;
  materials: MaterialSet;
  blueprint: Blueprint;
  exam: RenderedExam;
  key: AnswerKey;
  pdf: Uint8Array;
  regenerated_questions: number;
  /** Wall-clock time of the writeExam and renderExam calls for this test, and the spend they added (0 when served from the call cache). */
  generate_ms: number;
  spend_usd: number;
  /** Model calls those steps made, and how many the call cache served. */
  calls: number;
  cached_calls: number;
};

/** A test that could not be generated: E3 counts it as a failed exam; E4 to E7 and R1 to R5 skip it and say so. */
export type FailedExamSetEntry = {
  pack: Pack;
  form: MaterialForm;
  generation: number;
  stage: "writeExam" | "renderExam";
  error: string;
};

export type ExamSet = { entries: ExamSetEntry[]; failed: FailedExamSetEntry[] };

export const entryLabel = (e: { pack: Pack; form: MaterialForm; generation: number }) => `${e.pack.manifest.id}/${e.form}/v${e.generation}`;

/** One failure line per test that could not be generated, for evals that skip it. */
export const skippedNotes = (set: ExamSet): string[] =>
  set.failed.map((f) => `${entryLabel(f)}: skipped, not generated (${f.stage} failed: ${f.error})`);

/** Spend-cap (402) and not-implemented (501) failures stop the whole set: every later test would fail the same way. */
const STOPS_THE_SET = new Set([402, NOT_IMPLEMENTED_STATUS]);

/** The pipeline stages the exam set calls; tests swap them for fakes. */
export const EXAM_SET_STAGES = { extractStyle, ingestMaterials, planExam, writeExam, renderExam };
export type ExamSetStages = typeof EXAM_SET_STAGES;

/** Packs to run: those named by `pack` (all when unset) that have material for `form` (any form when unset). */
export function filterPacks(packs: Pack[], filter: { pack?: string[]; form?: MaterialForm }): Pack[] {
  return packs.filter(
    (p) => (filter.pack === undefined || filter.pack.includes(p.manifest.id)) && (filter.form === undefined || p.manifest.materials[filter.form] !== null),
  );
}

async function materialInputs(pack: Pack, form: MaterialForm, snapshotUrl: string): Promise<MaterialInput[]> {
  const materials = pack.manifest.materials;
  if (form === "web") return [{ kind: "url", url: snapshotUrl }];
  if (form === "topic_list") return [{ kind: "topic_list", text: await readFile(path.join(pack.dir, materials.topic_list!), "utf8") }];
  const files = form === "deck" ? [materials.deck!] : materials.pdf_deck!;
  return Promise.all(files.map(async (file) => ({ kind: "file" as const, file: await loadFile(path.join(pack.dir, file)) })));
}

/**
 * Two generations per pack per material form, from the profile the pipeline itself extracts
 * from the samples that are not held back. Shared by E3 to E7 and R1 to R5. A test whose writeExam or
 * renderExam fails is recorded as failed and the rest continue.
 */
export async function buildExamSet(packs: Pack[], deps: PipelineDeps, onlyForm?: MaterialForm, stages: ExamSetStages = EXAM_SET_STAGES): Promise<ExamSet> {
  const routes = new Map(
    await Promise.all(
      packs.filter((pack) => pack.manifest.materials.web !== null).map(async (pack) => {
        const body = await readFile(path.join(pack.dir, pack.manifest.materials.web!.snapshot), "utf8");
        return [`/${pack.manifest.id}/page.html`, { status: 200, body, contentType: "text/html; charset=utf-8" }] as const;
      }),
    ),
  );
  const server = await startFixtureServer(routes);
  // Records the fixed fixture URL; only the fetch goes to this run's random port.
  deps = { ...deps, fetchImpl: server.fetch };
  try {
    const entries: ExamSetEntry[] = [];
    const failed: FailedExamSetEntry[] = [];
    for (const pack of packs) {
      const samples = await Promise.all(
        pack.manifest.samples.filter((s) => !s.held_back).map((s) => loadFile(path.join(pack.dir, s.file))),
      );
      const style = need(await stages.extractStyle(samples, deps), "extractStyle");
      for (const form of MATERIAL_FORMS.filter((f) => pack.manifest.materials[f] !== null && (onlyForm === undefined || f === onlyForm))) {
        const inputs = await materialInputs(pack, form, server.url(`/${pack.manifest.id}/page.html`));
        const materials = need(await stages.ingestMaterials(inputs, deps), "ingestMaterials");
        const earlier: AvoidText[] = [];
        for (let generation = 1; generation <= GENERATIONS_PER_FORM; generation++) {
          const seed = `${pack.manifest.id}/${form}/${generation}`;
          const startedAt = Date.now();
          const before = deps.llm.spend();
          const blueprint = need(stages.planExam(style, materials, { version: generation, seed }), "planExam");
          const fail = (stage: FailedExamSetEntry["stage"], result: { error: string; status: number }) => {
            if (result.status === NOT_IMPLEMENTED_STATUS) throw new Blocked("stage_not_implemented", result.error);
            if (STOPS_THE_SET.has(result.status)) throw new Blocked("stage_failed", `${stage} failed: ${result.error}`);
            failed.push({ pack, form, generation, stage, error: result.error });
          };
          const written = await stages.writeExam(blueprint, { style, materials, avoid: [...earlier] }, deps);
          if (written.error !== null) {
            fail("writeExam", written);
            continue;
          }
          const rendered = await stages.renderExam(written.data.exam, style.layout);
          if (rendered.error !== null) {
            fail("renderExam", rendered);
            continue;
          }
          const generate_ms = Date.now() - startedAt;
          const after = deps.llm.spend();
          const spend_usd = after.total_usd - before.total_usd;
          earlier.push(...written.data.exam.questions.map(avoidFromQuestion));
          entries.push({
            pack,
            form,
            generation,
            style,
            materials,
            blueprint,
            exam: rendered.data.exam,
            key: written.data.key,
            pdf: rendered.data.pdf,
            regenerated_questions: written.data.regenerated_questions,
            generate_ms,
            spend_usd,
            calls: after.calls - before.calls,
            cached_calls: after.cached_calls - before.cached_calls,
          });
        }
      }
    }
    return { entries, failed };
  } finally {
    await server.close();
  }
}
