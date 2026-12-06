import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AnswerKey, Blueprint, MaterialSet, RenderedExam, StyleProfile } from "@/lib/schemas";
import {
  AvoidText,
  MaterialInput,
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
import { need } from "./types";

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
 * from the samples that are not held back. Shared by E3 to E7.
 */
export async function buildExamSet(packs: Pack[], deps: PipelineDeps, onlyForm?: MaterialForm): Promise<ExamSetEntry[]> {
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
    for (const pack of packs) {
      const samples = await Promise.all(
        pack.manifest.samples.filter((s) => !s.held_back).map((s) => loadFile(path.join(pack.dir, s.file))),
      );
      const style = need(await extractStyle(samples, deps), "extractStyle");
      for (const form of MATERIAL_FORMS.filter((f) => pack.manifest.materials[f] !== null && (onlyForm === undefined || f === onlyForm))) {
        const inputs = await materialInputs(pack, form, server.url(`/${pack.manifest.id}/page.html`));
        const materials = need(await ingestMaterials(inputs, deps), "ingestMaterials");
        const earlier: AvoidText[] = [];
        for (let generation = 1; generation <= GENERATIONS_PER_FORM; generation++) {
          const seed = `${pack.manifest.id}/${form}/${generation}`;
          const startedAt = Date.now();
          const before = deps.llm.spend();
          const blueprint = need(planExam(style, materials, { version: generation, seed }), "planExam");
          const written = need(await writeExam(blueprint, { style, materials, avoid: [...earlier] }, deps), "writeExam");
          const rendered = need(await renderExam(written.exam, style.layout), "renderExam");
          const generate_ms = Date.now() - startedAt;
          const after = deps.llm.spend();
          const spend_usd = after.total_usd - before.total_usd;
          earlier.push(...written.exam.questions.map(avoidFromQuestion));
          entries.push({
            pack,
            form,
            generation,
            style,
            materials,
            blueprint,
            exam: rendered.exam,
            key: written.key,
            pdf: rendered.pdf,
            regenerated_questions: written.regenerated_questions,
            generate_ms,
            spend_usd,
            calls: after.calls - before.calls,
            cached_calls: after.cached_calls - before.cached_calls,
          });
        }
      }
    }
    return entries;
  } finally {
    await server.close();
  }
}
