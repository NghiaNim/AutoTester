import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { MaterialInput, NOT_IMPLEMENTED_STATUS, ingestMaterials, planExam } from "@/lib/pipeline";
import type { MaterialSet } from "@/lib/schemas";
import { factSurvives } from "../lib/facts";
import { Route, startFixtureServer } from "../lib/fixture-server";
import type { MaterialForm } from "../lib/exam-set";
import { loadFile } from "../lib/packs";
import { Blocked, EvalDef, atLeast, every, need } from "../lib/types";

const BadSourceSchema = z.discriminatedUnion("kind", [
  z.object({ id: z.string(), kind: z.literal("file"), file: z.string(), why: z.string() }),
  z.object({ id: z.string(), kind: z.literal("topic_list"), text: z.string(), why: z.string() }),
  z.object({
    id: z.string(),
    kind: z.literal("url"),
    status: z.number().int(),
    body: z.string(),
    content_type: z.string(),
    why: z.string(),
  }),
]);

function textOf(set: MaterialSet): string {
  return set.chunks.map((c) => c.text).join("\n\n");
}

/** What E1 feeds the pipeline: planted facts are looked for in each of these. */
type InputType = "deck" | "web" | "pdf_deck" | "scanned_pdf";
const INPUT_TYPES: InputType[] = ["deck", "web", "pdf_deck", "scanned_pdf"];
const TYPE_LABEL: Record<InputType, string> = {
  deck: "slide deck",
  web: "web page",
  pdf_deck: "PDF lecture deck",
  scanned_pdf: "scanned PDF deck",
};
/** `--form` narrows E1 to one form; the scanned deck belongs with the PDF deck. */
const typesFor = (form: MaterialForm | undefined): InputType[] =>
  form === undefined ? INPUT_TYPES : form === "pdf_deck" ? ["pdf_deck", "scanned_pdf"] : form === "deck" || form === "web" ? [form] : [];

export const e01: EvalDef = {
  id: "E1",
  title: "Ingestion",
  kind: "gate",
  milestone: "M2",
  measure: "Share of planted facts found in the extracted text, per input type. Behavior on blocked or empty sources.",
  bar: "At least 95% per type. Every bad source raises a visible error and blocks generation.",

  async run(ctx) {
    const badDir = path.join(ctx.root, "fixtures", "bad-sources");
    const badSources = z.array(BadSourceSchema).min(1).parse(JSON.parse(await readFile(path.join(badDir, "manifest.json"), "utf8")));

    // Owner packs have no planted facts: they join E2 and E3 only.
    const packs = ctx.packs.filter((p) => p.manifest.split !== "owner");
    if (packs.length === 0) throw new Blocked("fixtures_missing", "no dev packs selected: E1 measures planted facts, and owner packs have none");
    const types = typesFor(ctx.form);
    const checkTopicLists = ctx.form === undefined || ctx.form === "topic_list";

    const routes = new Map<string, Route>();
    for (const pack of packs) {
      if (pack.manifest.materials.web === null) continue;
      const body = await readFile(path.join(pack.dir, pack.manifest.materials.web.snapshot), "utf8");
      routes.set(`/${pack.manifest.id}/page.html`, { status: 200, body, contentType: "text/html; charset=utf-8" });
    }
    for (const source of badSources) {
      if (source.kind === "url") routes.set(`/bad/${source.id}`, { status: source.status, body: source.body, contentType: source.content_type });
    }
    const server = await startFixtureServer(routes);
    // Records the fixed fixture URL; only the fetch goes to this run's random port.
    const deps = { ...ctx.deps, fetchImpl: server.fetch };

    const failures: string[] = [];
    const found: Record<InputType, number> = { deck: 0, web: 0, pdf_deck: 0, scanned_pdf: 0 };
    const total: Record<InputType, number> = { deck: 0, web: 0, pdf_deck: 0, scanned_pdf: 0 };
    let topicListsFlagged = 0;
    let topicLists = 0;

    try {
      for (const pack of packs) {
        const { id, materials } = pack.manifest;
        const inputsFor = async (type: InputType): Promise<MaterialInput[] | null> => {
          const load = async (file: string): Promise<MaterialInput> => ({ kind: "file", file: await loadFile(path.join(pack.dir, file)) });
          if (type === "deck") return materials.deck === null ? null : [await load(materials.deck)];
          if (type === "web") return materials.web === null ? null : [{ kind: "url", url: server.url(`/${id}/page.html`) }];
          if (type === "pdf_deck") return materials.pdf_deck === null ? null : Promise.all(materials.pdf_deck.map(load));
          return materials.scanned_pdf === null ? null : [await load(materials.scanned_pdf)];
        };
        for (const type of types) {
          const inputs = await inputsFor(type);
          if (inputs === null) continue;
          const text = textOf(need(await ingestMaterials(inputs, deps), "ingestMaterials"));
          for (const fact of pack.plantedFacts) {
            total[type] += 1;
            if (factSurvives(fact, text)) found[type] += 1;
            else failures.push(`${id}/${type}: lost fact ${fact.id} — ${fact.fact}`);
          }
        }
        if (checkTopicLists && materials.topic_list !== null) {
          topicLists += 1;
          const listText = await readFile(path.join(pack.dir, materials.topic_list), "utf8");
          const listSet = need(await ingestMaterials([{ kind: "topic_list", text: listText }], ctx.deps), "ingestMaterials");
          if (listSet.topic_list_only && listSet.chunks.length === 0) topicListsFlagged += 1;
          else failures.push(`${id}/topic_list: not flagged as topic-list-only`);
        }
      }

      let refused = 0;
      for (const source of badSources) {
        const input: MaterialInput =
          source.kind === "file"
            ? { kind: "file", file: await loadFile(path.join(badDir, source.file)) }
            : source.kind === "url"
              ? { kind: "url", url: server.url(`/bad/${source.id}`) }
              : { kind: "topic_list", text: source.text };
        const result = await ingestMaterials([input], deps);
        if (result.error !== null && result.status === NOT_IMPLEMENTED_STATUS) {
          throw new Blocked("stage_not_implemented", result.error);
        }
        if (result.error !== null && result.error.trim().length > 0) refused += 1;
        else failures.push(`bad source ${source.id} was accepted (${source.why})`);
      }

      const empty = { schema_version: 1, id: "empty", chunks: [], topics: [{ id: "t1", name: "Anything", weight: 1, chunk_ids: [], excluded: false, unit: "Materials" }], topic_list_only: false } as MaterialSet;
      const style = packs[0]?.style ?? ctx.packs[0]?.style;
      if (!style) throw new Blocked("fixtures_missing", "no style packs found under fixtures/packs");
      const plan = planExam(style, empty, { version: 1, seed: "empty" });
      if (plan.error !== null && plan.status === NOT_IMPLEMENTED_STATUS) throw new Blocked("stage_not_implemented", plan.error);
      const blocksGeneration = plan.error !== null;
      if (!blocksGeneration) failures.push("planExam produced a blueprint from empty materials");

      return {
        measures: [
          ...types.map((type) => atLeast(`planted facts found, ${TYPE_LABEL[type]}`, found[type], total[type], 95)),
          ...(checkTopicLists ? [every("topic lists flagged as general knowledge", topicListsFlagged, topicLists)] : []),
          every("bad sources refused with an error", refused, badSources.length),
          every("empty materials block generation", blocksGeneration ? 1 : 0, 1),
        ],
        failures,
      };
    } finally {
      await server.close();
    }
  },
};
