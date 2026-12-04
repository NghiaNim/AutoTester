import { transcribeImage } from "@/lib/extract/image-text";
import { docxParagraphs, pptxSlides } from "@/lib/extract/office";
import { readPdfPages } from "@/lib/extract/pdf-pages";
import type { InputFile, PipelineDeps } from "@/lib/pipeline/types";
import { Result, err, ok } from "@/lib/utils/result";

const MIN_WORDS = 8;
type Page = { page: number; text: string };

/** The text blocks of past exams long enough to be a question (8+ words), split on blank lines. */
export function pastQuestionTexts(pages: Page[]): string[] {
  return pages
    .flatMap((p) => p.text.split(/\r?\n\s*\r?\n/))
    .map((block) => block.trim())
    .filter((block) => block.split(/\s+/).length >= MIN_WORDS);
}

/** Reads one past exam to pages of text, whatever its type. */
export async function readSample(file: InputFile, deps: PipelineDeps): Promise<Result<Page[]>> {
  const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
  try {
    if (ext === ".pdf") return await readPdfPages(file, deps);
    if (ext === ".docx") return ok([{ page: 1, text: (await docxParagraphs(file.bytes)).join("\n\n") }]);
    if (ext === ".pptx") return ok((await pptxSlides(file.bytes)).map((s) => ({ page: s.slide, text: s.text })));
  } catch (e) {
    return err(`${file.name} could not be read: ${e instanceof Error ? e.message : String(e)}`, 422);
  }
  const text = await transcribeImage(file, deps);
  if (text.error !== null) return text;
  return ok([{ page: 1, text: text.data.text }]);
}
