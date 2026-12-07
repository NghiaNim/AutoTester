import type { MaterialChunk, MaterialSet } from "@/lib/schemas";

export type OutlineSlide = {
  chunk_id: string;
  file: string | null;
  page: number | null;
  slide: number | null;
  url: string | null;
  /** "p. 12", "slide 3", or "part 2" for a document or web page read in pieces. */
  label: string;
  title: string;
};
export type OutlineTopic = { id: string; name: string; slides: OutlineSlide[] };
export type OutlineUnit = { name: string; topics: OutlineTopic[] };
export type Outline = { units: OutlineUnit[]; slide_count: number };

const TITLE_CHARS = 80;

/** The chunk's first non-empty line as a plain one-line title. */
export function slideTitle(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:#{1,6}|[-*+•>]|\d+[.)])\s+/, "")
      .replace(/\*\*|__/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!line) continue;
    return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1).trimEnd()}…` : line;
  }
  return "";
}

const sourceKey = (c: MaterialChunk) => (c.source.kind === "file" ? `f:${c.source.file}` : c.source.kind === "url" ? `u:${c.source.url}` : "t");

/** Where a chunk sits, for the outline and for a question's sources. `position` maps chunk id → 1-based place within its file or URL. */
export function slideOf(chunk: MaterialChunk, position: Map<string, number>): OutlineSlide {
  const s = chunk.source;
  const file = s.kind === "file" ? s.file : null;
  const page = s.kind === "file" ? s.page : null;
  const slide = s.kind === "file" ? s.slide : null;
  const label = page !== null ? `p. ${page}` : slide !== null ? `slide ${slide}` : `part ${position.get(chunk.id) ?? 1}`;
  return { chunk_id: chunk.id, file, page, slide, url: s.kind === "url" ? s.url : null, label, title: slideTitle(chunk.text) };
}

/** 1-based position of each chunk among the chunks of its own file or URL. */
export function chunkPositions(set: MaterialSet): Map<string, number> {
  const seen = new Map<string, number>();
  const out = new Map<string, number>();
  for (const c of set.chunks) {
    const k = sourceKey(c);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(c.id, n);
  }
  return out;
}

/** Units, topics and slides in the order of the materials, as the learner browses them. */
export function libraryOutline(set: MaterialSet): Outline {
  const chunks = new Map(set.chunks.map((c) => [c.id, c]));
  const position = chunkPositions(set);
  const units: OutlineUnit[] = [];
  for (const topic of set.topics) {
    let unit = units.find((u) => u.name === topic.unit);
    if (!unit) {
      unit = { name: topic.unit, topics: [] };
      units.push(unit);
    }
    unit.topics.push({
      id: topic.id,
      name: topic.name,
      slides: topic.chunk_ids.map((id) => chunks.get(id)).filter((c): c is MaterialChunk => Boolean(c)).map((c) => slideOf(c, position)),
    });
  }
  return { units, slide_count: set.chunks.length };
}
