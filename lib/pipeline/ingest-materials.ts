import path from "node:path";
import { z } from "zod";
import { MIN_SOURCE_WORDS, chunkText, wordCount } from "@/lib/extract/chunk";
import { fetchPage } from "@/lib/extract/fetch-page";
import { htmlToText } from "@/lib/extract/html";
import { VISION_MIMES, transcribeImage } from "@/lib/extract/image-text";
import { docxParagraphs, pptxSlides } from "@/lib/extract/office";
import { readPdfPages } from "@/lib/extract/pdf-pages";
import { loadPrompt } from "@/lib/prompts/load";
import { MaterialSetSchema } from "@/lib/schemas";
import type { MaterialChunk, MaterialSet, MaterialTopic, SourceLocation } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { shortHash } from "@/lib/utils/hash";
import { Result, err, ok } from "@/lib/utils/result";
import type { InputFile, MaterialInput, PipelineDeps } from "./types";

const IMAGE_CONCURRENCY = 4;
const SUMMARY_WORDS = 60;

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const SUPPORTED = "a slide deck (.pptx), a Word document (.docx), a picture (PNG, JPEG, GIF or WebP), a web link or a topic list";

export const TopicMapSchema = z.object({
  units: z.array(
    z.object({
      name: z.string().describe("Short unit name in the materials' own terms: a lecture, chapter or major part"),
      topics: z.array(
        z.object({
          name: z.string().describe("Short topic name in the materials' own terms"),
          weight: z.number().describe("Relative share of the materials this topic takes up; positive"),
          chunk_ids: z.array(z.string()).describe("IDs of the chunks that teach this topic, copied exactly"),
        }),
      ),
    }),
  ),
});

type Piece = { text: string; source: SourceLocation };
type FileKind = "pdf" | "docx" | "pptx" | "image" | "unknown";

function fileKind(file: InputFile): FileKind {
  const mime = file.mime.toLowerCase().split(";")[0]!.trim();
  const ext = path.extname(file.name).toLowerCase();
  if (mime === "application/pdf" || ext === ".pdf") return "pdf";
  if (mime === DOCX_MIME || ext === ".docx") return "docx";
  if (mime === PPTX_MIME || ext === ".pptx") return "pptx";
  if (mime.startsWith("image/")) return "image";
  return "unknown";
}

const fileSource = (file: string, slide: number | null = null, page: number | null = null): SourceLocation => ({ kind: "file", file, page, slide });
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readDeck(file: InputFile, deps: PipelineDeps): Promise<Result<Piece[]>> {
  let slides;
  try {
    slides = await pptxSlides(file.bytes);
  } catch (e) {
    return err(`${file.name} could not be read as a slide deck: ${errorText(e)}`, 422);
  }
  const pictures = slides.flatMap((s) => s.images.filter((image) => VISION_MIMES.has(image.mime)).map((image) => ({ slide: s.slide, image })));
  const transcribed = await mapLimit(pictures, IMAGE_CONCURRENCY, (p) => transcribeImage(p.image, deps));
  const extra = new Map<number, string[]>();
  for (const [i, result] of transcribed.entries()) {
    const { slide, image } = pictures[i]!;
    if (result.error !== null) return err(`${file.name}, slide ${slide}: could not read the picture ${image.name}: ${result.error}`, result.status);
    if (result.data.has_content && result.data.text) extra.set(slide, [...(extra.get(slide) ?? []), result.data.text]);
  }
  // Every slide is one chunk, its pictures' transcriptions appended to its text.
  return ok(
    slides
      .map((s) => ({ text: [s.text, ...(extra.get(s.slide) ?? [])].filter(Boolean).join("\n\n"), source: fileSource(file.name, s.slide) }))
      .filter((p) => p.text.length > 0),
  );
}

async function readFileInput(file: InputFile, deps: PipelineDeps): Promise<Result<Piece[]>> {
  switch (fileKind(file)) {
    case "pdf":
    {
      const read = await readPdfPages(file, deps);
      if (read.error !== null) return read;
      return ok(read.data.filter((p) => p.text.length > 0).map((p) => ({ text: p.text, source: fileSource(file.name, null, p.page) })));
    }
    case "pptx":
      return readDeck(file, deps);
    case "docx": {
      try {
        const text = (await docxParagraphs(file.bytes)).join("\n\n");
        return ok(chunkText(text).map((t) => ({ text: t, source: fileSource(file.name) })));
      } catch (e) {
        return err(`${file.name} could not be read as a Word document: ${errorText(e)}`, 422);
      }
    }
    case "image": {
      const read = await transcribeImage(file, deps);
      if (read.error !== null) return read;
      return ok(chunkText(read.data.text).map((t) => ({ text: t, source: fileSource(file.name) })));
    }
    default:
      return err(`${file.name}: this kind of file (${file.mime}) is not supported. Use ${SUPPORTED}.`, 415);
  }
}

async function readUrl(url: string, deps: PipelineDeps): Promise<Result<Piece[]>> {
  const page = await fetchPage(url, { fetchImpl: deps.fetchImpl, allowPrivateHosts: deps.allowPrivateHosts });
  if (page.error !== null) return page;
  const source: SourceLocation = { kind: "url", url };
  return ok(chunkText(htmlToText(page.data.html).text).map((text) => ({ text, source })));
}

/** Topic names from a typed list: one per non-empty line, bullets and numbering stripped, duplicates dropped. */
function topicListLines(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const name = raw
      .replace(/^\s*(?:#+|[-*•‣◦–+]|\(?\d+(?:\.\d+)*[.):]|\(?[a-z][.)])\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

const setId = (chunks: MaterialChunk[], topics: MaterialTopic[]) => "ms-" + shortHash({ chunks: chunks.map((c) => c.id), topics: topics.map((t) => t.name) });

function finish(set: MaterialSet): Result<MaterialSet> {
  const parsed = MaterialSetSchema.safeParse(set);
  if (!parsed.success) return err(`ingestMaterials built an invalid material set: ${parsed.error.message}`, 500);
  return ok(parsed.data);
}

async function mapTopics(chunks: MaterialChunk[], hints: string[], deps: PipelineDeps): Promise<Result<MaterialTopic[]>> {
  const prompt = await loadPrompt("topic-map", 2);
  const listing = chunks.map((c) => `[${c.id}] ${c.text.split(/\s+/).filter(Boolean).slice(0, SUMMARY_WORDS).join(" ")}`).join("\n");
  const user = hints.length > 0 ? `${listing}\n\nTopic names the student typed:\n${hints.map((h) => `- ${h}`).join("\n")}` : listing;
  const { model, temperature } = deps.models.extract;
  const result = await deps.llm.structured({
    role: "extract",
    model,
    temperature,
    system: prompt.text,
    user: [{ type: "text", text: user }],
    schema: TopicMapSchema,
    schema_name: "topic_map",
    prompt_version: prompt.version,
    max_tokens: 32000,
  });
  if (result.error !== null) return err(`Could not map the materials to topics: ${result.error}`, result.status);

  // Code owns the structure: drop unknown chunk IDs, empty topics and empty units, order units by material, normalize weights.
  const position = new Map(chunks.map((c, i) => [c.id, i]));
  const units = result.data.value.units
    .map((u) => ({
      name: u.name.replace(/\s+/g, " ").trim() || "Materials",
      topics: u.topics
        .map((t) => ({
          name: t.name.replace(/\s+/g, " ").trim(),
          weight: Number.isFinite(t.weight) ? Math.max(0, t.weight) : 0,
          chunk_ids: [...new Set(t.chunk_ids.filter((id) => position.has(id)))],
        }))
        .filter((t) => t.name.length > 0 && t.chunk_ids.length > 0),
    }))
    .filter((u) => u.topics.length > 0);
  const first = (u: { topics: { chunk_ids: string[] }[] }) => Math.min(...u.topics.flatMap((t) => t.chunk_ids.map((id) => position.get(id)!)));
  units.sort((a, b) => first(a) - first(b));
  const kept = units.flatMap((u) => u.topics.map((t) => ({ ...t, unit: u.name })));
  if (kept.length === 0) return err("Could not map the materials to topics: the model named no topics that match the materials", 502);

  // Every chunk belongs to a topic: one the model left out joins the topic of the nearest earlier assigned chunk, else the next one.
  const owner = new Map<number, number>();
  kept.forEach((t, k) => t.chunk_ids.forEach((id) => owner.set(position.get(id)!, owner.get(position.get(id)!) ?? k)));
  const assigned = [...owner.keys()].sort((a, b) => a - b);
  chunks.forEach((chunk, i) => {
    if (owner.has(i)) return;
    const before = assigned.filter((j) => j < i).at(-1);
    const nearest = before ?? assigned.find((j) => j > i)!;
    kept[owner.get(nearest)!]!.chunk_ids.push(chunk.id);
  });
  for (const t of kept) t.chunk_ids.sort((a, b) => position.get(a)! - position.get(b)!);

  const total = kept.reduce((sum, t) => sum + t.weight, 0);
  return ok(
    kept.map((t, i) => ({
      id: `t${i + 1}`,
      name: t.name,
      weight: total > 0 ? t.weight / total : 1 / kept.length,
      chunk_ids: t.chunk_ids,
      excluded: false,
      unit: t.unit,
    })),
  );
}

/**
 * Turns study materials into chunks with stable IDs and a weighted topic map.
 * A source with almost no text is refused with an error naming it; a topic list alone needs no model call.
 */
export async function ingestMaterials(inputs: MaterialInput[], deps: PipelineDeps): Promise<Result<MaterialSet>> {
  if (inputs.length === 0) return err("No materials were given", 400);

  const hints: string[] = [];
  const chunks: MaterialChunk[] = [];
  const usedKeys = new Set<string>();

  for (const input of inputs) {
    if (input.kind === "topic_list") {
      const lines = topicListLines(input.text);
      if (lines.length === 0) return err("The topic list is empty: type at least one topic", 422);
      hints.push(...lines.filter((l) => !hints.includes(l)));
      continue;
    }

    const label = input.kind === "file" ? input.file.name : input.url;
    const read = input.kind === "file" ? await readFileInput(input.file, deps) : await readUrl(input.url, deps);
    if (read.error !== null) return read;
    const words = read.data.reduce((sum, p) => sum + wordCount(p.text), 0);
    if (words < MIN_SOURCE_WORDS) {
      return input.kind === "url"
        ? err(`${label}: the page has almost no text (${words} words); it may need JavaScript, which is not run`, 422)
        : err(`${label} has almost no readable text (${words} words); there is nothing to write questions from`, 422);
    }

    // Chunk IDs are stable for the same source: a hash of its name or URL, then the chunk's position.
    let key = label;
    for (let n = 2; usedKeys.has(key); n++) key = `${label}#${n}`;
    usedKeys.add(key);
    const prefix = shortHash(key, 8);
    read.data.forEach((piece, index) => chunks.push({ id: `${prefix}-${index}`, text: piece.text, source: piece.source }));
  }

  if (chunks.length === 0) {
    const topics = hints.map((name, i): MaterialTopic => ({ id: `t${i + 1}`, name, weight: 1, chunk_ids: [], excluded: false, unit: name }));
    return finish({ schema_version: 1, id: setId([], topics), chunks: [], topics, topic_list_only: true });
  }

  const topics = await mapTopics(chunks, hints, deps);
  if (topics.error !== null) return topics;
  return finish({ schema_version: 1, id: setId(chunks, topics.data), chunks, topics: topics.data, topic_list_only: false });
}
