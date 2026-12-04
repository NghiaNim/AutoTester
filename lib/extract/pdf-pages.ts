import { z } from "zod";
import type { InputFile, PipelineDeps } from "@/lib/pipeline/types";
import { loadPrompt } from "@/lib/prompts/load";
import type { Prompt } from "@/lib/prompts/load";
import { mapLimit } from "@/lib/utils/concurrency";
import { Result, err, ok } from "@/lib/utils/result";
import { splitPdf } from "./pdf";

export const PDF_PAGES_PER_CALL = 20;
const RANGE_CONCURRENCY = 4;

const PdfPagesSchema = z.object({
  pages: z.array(
    z.object({
      page: z.number().int().describe("Page number counted from 1 at the first page of the file you were given"),
      text: z.string().describe("Everything printed on the page in reading order; empty for a blank page"),
    }),
  ),
});

type Page = { page: number; text: string };

/** Pages 1..count that the answer lacks, plus a note when a page appears twice or out of range. */
function problems(pages: Page[], count: number): { missing: number[]; repeated: boolean; ok: boolean } {
  const seen = new Map<number, number>();
  for (const p of pages) seen.set(p.page, (seen.get(p.page) ?? 0) + 1);
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter((n) => !seen.has(n));
  const duplicated = [...seen.values()].some((n) => n > 1);
  const outOfRange = [...seen.keys()].some((n) => n < 1 || n > count);
  return { missing, repeated: duplicated || outOfRange, ok: missing.length === 0 && !duplicated && !outOfRange };
}

async function readRange(file: InputFile, part: { first: number; last: number; bytes: Uint8Array }, prompt: Prompt, deps: PipelineDeps): Promise<Result<Page[]>> {
  const { model, temperature } = deps.models.extract;
  const count = part.last - part.first + 1;
  const data_url = `data:application/pdf;base64,${Buffer.from(part.bytes).toString("base64")}`;
  const intro = `File ${file.name}, pages ${part.first} to ${part.last}: this file has ${count} page${count === 1 ? "" : "s"}, numbered 1 to ${count}.`;
  let missing: number[] = [];
  let repeated = false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const wrong = [missing.length > 0 ? `was missing pages ${missing.join(", ")}` : "", repeated ? "repeated or misnumbered a page" : ""].filter(Boolean).join(" and ");
    const note = attempt === 1 ? "" : `\n\nThe previous answer ${wrong}. Return every page from 1 to ${count} exactly once.`;
    const result = await deps.llm.structured({
      role: "extract",
      model,
      temperature,
      system: prompt.text,
      user: [
        { type: "text", text: intro + note },
        { type: "file", filename: file.name, data_url },
      ],
      schema: PdfPagesSchema,
      schema_name: "pdf_pages",
      prompt_version: prompt.version,
      max_tokens: 32000,
    });
    if (result.error !== null) return err(`${file.name}: pages ${part.first}–${part.last} could not be read: ${result.error}`, result.status);
    let pages = result.data.value.pages;
    // A model that numbered this range's pages absolutely (first..last) is read as such; the later ranges never overlap 1..count.
    if (part.first > 1 && pages.length > 0 && pages.every((p) => p.page >= part.first && p.page <= part.last)) {
      pages = pages.map((p) => ({ ...p, page: p.page - part.first + 1 }));
    }
    const check = problems(pages, count);
    if (check.ok) return ok([...pages].sort((a, b) => a.page - b.page).map((p) => ({ page: part.first + p.page - 1, text: p.text.trim() })));
    missing = check.missing;
    repeated = check.repeated;
  }
  const what = missing.length > 0 ? `missing page(s) ${missing.map((n) => part.first + n - 1).join(", ")}` : "pages repeated or numbered outside the file";
  return err(`${file.name}: pages ${part.first}–${part.last} could not be read: ${what}. The reader's answers are cached, so a plain rerun replays them; run \`npm run study -- prep <course folder> --fresh\` to read the file again (it costs a new read).`, 502);
}

/** Reads every page of a PDF to text with the vision model, 20 pages per call. Page numbers are absolute and each appears once. */
export async function readPdfPages(file: InputFile, deps: PipelineDeps): Promise<Result<Page[]>> {
  let parts;
  try {
    parts = await splitPdf(file.bytes, PDF_PAGES_PER_CALL);
  } catch (e) {
    return err(`${file.name} could not be read as a PDF: ${e instanceof Error ? e.message : String(e)}`, 422);
  }
  const prompt = await loadPrompt("pdf-pages");
  const ranges = await mapLimit(parts, RANGE_CONCURRENCY, (part) => readRange(file, part, prompt, deps));
  const pages: Page[] = [];
  for (const range of ranges) {
    if (range.error !== null) return range;
    pages.push(...range.data);
  }
  return ok(pages);
}
