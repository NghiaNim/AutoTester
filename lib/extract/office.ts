import path from "node:path";
import JSZip from "jszip";
import type { InputFile } from "@/lib/pipeline/types";
import { decodeEntities } from "./html";

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

async function openZip(bytes: Uint8Array, kind: string): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(bytes);
  } catch (e) {
    throw new Error(`not a valid ${kind} file (${e instanceof Error ? e.message : String(e)})`);
  }
}

/**
 * Text of each paragraph (`<w:p>` in Word, `<a:p>` in slides), in document order, empty ones dropped.
 * Runs are joined as written; tabs and line breaks inside a paragraph become spaces.
 */
function paragraphsOf(xml: string, ns: "w" | "a"): string[] {
  const paragraph = new RegExp(`<${ns}:p(?:\\s[^>]*)?>([\\s\\S]*?)</${ns}:p>`, "g");
  const piece = new RegExp(`<${ns}:t(?:\\s[^>]*)?>([^<]*)</${ns}:t>|<${ns}:(?:tab|br|cr)\\b[^>]*/>`, "g");
  const out: string[] = [];
  for (const [, body] of xml.matchAll(paragraph)) {
    let text = "";
    for (const [, run] of body!.matchAll(piece)) text += run !== undefined ? decodeEntities(run) : " ";
    text = text.replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  return out;
}

type Relationship = { id: string; type: string; target: string; external: boolean };

function relationshipsOf(xml: string): Relationship[] {
  const rels: Relationship[] = [];
  for (const [tag] of xml.matchAll(/<Relationship\s[^>]*>/g)) {
    const attrs: Record<string, string> = {};
    for (const [, name, value] of tag.matchAll(/([\w:]+)="([^"]*)"/g)) attrs[name!] = decodeEntities(value!);
    rels.push({ id: attrs.Id ?? "", type: attrs.Type ?? "", target: attrs.Target ?? "", external: attrs.TargetMode === "External" });
  }
  return rels;
}

/** Text of each paragraph of a Word document, in order, empty ones dropped. */
export async function docxParagraphs(bytes: Uint8Array): Promise<string[]> {
  const zip = await openZip(bytes, "Word");
  const document = zip.file("word/document.xml");
  if (!document) throw new Error("not a Word document: word/document.xml is missing");
  return paragraphsOf(await document.async("string"), "w");
}

export type PptxSlide = { slide: number; text: string; images: InputFile[] };

/**
 * Every slide of a deck in numeric order (`slide10` after `slide9`): its text, its speaker notes,
 * and the pictures placed on it (from the slide's relationships; layout and master art is not included).
 */
export async function pptxSlides(bytes: Uint8Array): Promise<PptxSlide[]> {
  const zip = await openZip(bytes, "PowerPoint");
  const slideFiles = Object.keys(zip.files)
    .map((name) => ({ name, match: /^ppt\/slides\/slide(\d+)\.xml$/.exec(name) }))
    .filter((f): f is { name: string; match: RegExpExecArray } => f.match !== null)
    .map((f) => ({ name: f.name, number: Number(f.match[1]) }))
    .sort((a, b) => a.number - b.number);
  if (slideFiles.length === 0) throw new Error("not a PowerPoint deck: it has no slides");

  const slides: PptxSlide[] = [];
  for (const [index, file] of slideFiles.entries()) {
    const xml = await zip.file(file.name)!.async("string");
    const relsFile = zip.file(`ppt/slides/_rels/slide${file.number}.xml.rels`);
    const rels = relsFile ? relationshipsOf(await relsFile.async("string")) : [];
    const resolve = (target: string) => path.posix.normalize(path.posix.join("ppt/slides", target));

    const lines = paragraphsOf(xml, "a");
    const notesRel = rels.find((r) => r.type.endsWith("/notesSlide") && !r.external);
    const notesFile = notesRel ? zip.file(resolve(notesRel.target)) : null;
    if (notesFile) {
      // Drop fields such as the slide-number placeholder; they are not notes.
      const notes = paragraphsOf((await notesFile.async("string")).replace(/<a:fld\b[\s\S]*?<\/a:fld>/g, ""), "a");
      if (notes.length > 0) lines.push("", "Speaker notes:", ...notes);
    }

    const images: InputFile[] = [];
    const seen = new Set<string>();
    for (const rel of rels) {
      if (!rel.type.endsWith("/image") || rel.external) continue;
      const target = resolve(rel.target);
      const mime = IMAGE_MIME[path.posix.extname(target).toLowerCase()];
      const media = zip.file(target);
      if (!mime || !media || seen.has(target)) continue;
      seen.add(target);
      images.push({ name: path.posix.basename(target), mime, bytes: await media.async("uint8array") });
    }

    slides.push({ slide: index + 1, text: lines.join("\n").trim(), images });
  }
  return slides;
}
