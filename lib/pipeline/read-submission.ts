import path from "node:path";
import convertHeic from "heic-convert";
import sharp from "sharp";
import { z } from "zod";
import { matchOptionLabel } from "@/lib/grade/objective";
import { loadPrompt } from "@/lib/prompts/load";
import { questionLabel } from "@/lib/render/exam-html";
import type { Layout } from "@/lib/render/exam-html";
import { decodeQr, parseQrPayload } from "@/lib/render/qr";
import { ReadingSetSchema, ReadingStateSchema } from "@/lib/schemas";
import type { ExamQuestion, PageReport, Reading, ReadingSet, RenderedExam } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { Result, err, ok } from "@/lib/utils/result";
import type { InputFile, PipelineDeps } from "./types";

const MAX_WIDTH = 1700;
const CONCURRENCY = 4;
/** Highest confidence a reading can keep once code has had to overrule what the reader said. */
const OVERRULED_CONFIDENCE = 0.3;

export const PageReadingSchema = z.object({
  questions: z.array(
    z.object({
      number: z.number().int(),
      state: ReadingStateSchema,
      selected_option: z.string().nullable(),
      transcription: z.string().nullable(),
      confidence: z.number(),
    }),
  ),
});
type RawReading = z.infer<typeof PageReadingSchema>["questions"][number];

type DecodedPage = { exam_id: string; page: number; page_count: number } | null;

/** A mark on a choice question, as a label on the paper; null unless it names exactly one of `labels`. */
export function normalizeOption(raw: string | null, labels: string[]): string | null {
  return raw === null ? null : matchOptionLabel(raw, labels);
}

/**
 * Places uploads by their page code, not their order. The first copy of a page wins; later copies are
 * duplicates; a page of another exam, or with no readable code, is foreign.
 */
export function pageReport(decoded: DecodedPage[], exam: RenderedExam): { report: PageReport; pageForUpload: (number | null)[] } {
  const expected = exam.layout_manifest.page_count;
  const seen = new Set<number>();
  const duplicate = new Set<number>();
  const foreign: PageReport["foreign"] = [];
  const pageForUpload = decoded.map((d, upload_index): number | null => {
    if (d === null) {
      foreign.push({ upload_index, reason: "no readable page code" });
      return null;
    }
    if (d.exam_id !== exam.id || d.page_count !== expected || d.page > expected) {
      foreign.push({ upload_index, reason: "belongs to another exam" });
      return null;
    }
    if (seen.has(d.page)) {
      duplicate.add(d.page);
      return null;
    }
    seen.add(d.page);
    return d.page;
  });
  const missing = Array.from({ length: expected }, (_, i) => i + 1).filter((p) => !seen.has(p));
  return { report: { expected_pages: expected, missing, duplicate: [...duplicate].sort((a, b) => a - b), foreign }, pageForUpload };
}

/** Upright PNG at most 1700 px wide. HEIC photos are decoded first; PDF is refused for now. */
async function normalizeUpload(file: InputFile): Promise<Result<Uint8Array>> {
  const mime = file.mime.toLowerCase();
  const ext = path.extname(file.name).toLowerCase();
  let bytes: Uint8Array = file.bytes;
  if (mime === "image/heic" || mime === "image/heif" || ext === ".heic" || ext === ".heif") {
    try {
      bytes = new Uint8Array(await convertHeic({ buffer: file.bytes, format: "JPEG", quality: 0.9 }));
    } catch (e) {
      return err(`${file.name} could not be decoded as a HEIC photo (${e instanceof Error ? e.message : String(e)}); export it as JPEG and try again`, 422);
    }
  } else if (mime === "application/pdf" || ext === ".pdf") {
    return err(`${file.name}: PDF uploads are not supported yet; upload a photo of each page`, 415);
  } else if (!mime.startsWith("image/")) return err(`${file.name}: upload pages as photos (JPEG or PNG), not ${file.mime}`, 415);
  try {
    const png = await sharp(bytes).rotate().resize({ width: MAX_WIDTH, withoutEnlargement: true }).png().toBuffer();
    return ok(new Uint8Array(png));
  } catch (e) {
    return err(`${file.name} could not be read as a picture: ${e instanceof Error ? e.message : String(e)}`, 422);
  }
}

/** One listed question: its number (which the reader returns), how it is printed on the page, and its kind. */
function describeQuestion(q: ExamQuestion, exam: RenderedExam, layout: Layout): string {
  const type = q.type.replace(/_/g, " ");
  const parts = q.parts ? `; parts ${q.parts.map((p) => p.label).join(", ")}` : "";
  const section = layout.numbering === "per_section" ? exam.sections.find((s) => s.id === q.section_id)?.title : undefined;
  const printed = `printed as "${questionLabel(q, exam, layout)}"${section ? ` in "${section}"` : ""}`;
  return q.options ? `number ${q.number} (${printed}; ${type}; options ${q.options.map((o) => o.label).join(", ")})` : `number ${q.number} (${printed}; ${type}${parts})`;
}

const unreadable = (number: number, confidence: number, page: number | null): Reading => ({ number, state: "unreadable", transcription: null, selected_option: null, confidence, page });

/** Code's view of one raw reading: options must be on the paper, an answer must carry content, confidence in [0, 1]. */
function settle(q: ExamQuestion, raw: RawReading, page: number): Reading {
  const confidence = Math.min(1, Math.max(0, Number.isFinite(raw.confidence) ? raw.confidence : 0));
  if (raw.state === "blank") return { number: q.number, state: "blank", transcription: null, selected_option: null, confidence, page };
  if (raw.state === "unreadable") return unreadable(q.number, confidence, page);
  const text = raw.transcription?.trim() || null;
  if (q.options) {
    const labels = q.options.map((o) => o.label);
    const option = normalizeOption(raw.selected_option, labels) ?? (raw.selected_option === null ? normalizeOption(text, labels) : null);
    if (option === null) return unreadable(q.number, Math.min(confidence, OVERRULED_CONFIDENCE), page);
    return { number: q.number, state: "answered", transcription: text, selected_option: option, confidence, page };
  }
  if (text === null) return unreadable(q.number, Math.min(confidence, OVERRULED_CONFIDENCE), page);
  return { number: q.number, state: "answered", transcription: text, selected_option: null, confidence, page };
}

/**
 * Identifies each uploaded page by its QR code, reports missing, duplicate and foreign pages, and reads each
 * identified page with the vision model. A question with no reading is unreadable; nothing is ever invented.
 */
export async function readSubmission(exam: RenderedExam, pages: InputFile[], deps: PipelineDeps, layout: Layout): Promise<Result<ReadingSet>> {
  const read = await readSubmissionWithPages(exam, pages, deps, layout);
  return read.error === null ? ok(read.data.readings) : read;
}

type Placed = { images: Uint8Array[]; report: PageReport; pageForUpload: (number | null)[] };

/** Normalizes every upload and places it by its page code. */
async function place(exam: RenderedExam, pages: InputFile[]): Promise<Result<Placed>> {
  if (pages.length === 0) return err("No pages were uploaded", 400);
  const images: Uint8Array[] = [];
  for (const file of pages) {
    const image = await normalizeUpload(file);
    if (image.error !== null) return image;
    images.push(image.data);
  }
  const decoded = await Promise.all(images.map(async (image) => {
    const text = await decodeQr(image);
    return text === null ? null : parseQrPayload(text);
  }));
  return ok({ images, ...pageReport(decoded, exam) });
}

/**
 * Which page of `exam` each upload shows (null for a duplicate copy or a page that is not this exam's), and the
 * missing, duplicate and foreign pages: readSubmission's own page identification, without reading anything.
 */
export async function identifyPages(exam: RenderedExam, uploads: InputFile[]): Promise<Result<{ pageForUpload: (number | null)[]; report: PageReport }>> {
  const placed = await place(exam, uploads);
  return placed.error === null ? ok({ pageForUpload: placed.data.pageForUpload, report: placed.data.report }) : placed;
}

const asPageImages = (exam: RenderedExam, placed: Placed): (InputFile | undefined)[] => {
  const out: (InputFile | undefined)[] = Array.from({ length: exam.layout_manifest.page_count }, () => undefined);
  placed.pageForUpload.forEach((page, upload) => {
    if (page !== null) out[page - 1] = { name: `page-${page}.png`, mime: "image/png", bytes: placed.images[upload]! };
  });
  return out;
};

/** The normalized page images in page order (`[i]` is page i + 1; a page that was not handed in is undefined), without reading them. */
export async function pageImages(exam: RenderedExam, pages: InputFile[]): Promise<Result<(InputFile | undefined)[]>> {
  const placed = await place(exam, pages);
  return placed.error === null ? ok(asPageImages(exam, placed.data)) : placed;
}

/** Like readSubmission, and also returns the normalized page images in page order, for the grader to see the handwriting. */
export async function readSubmissionWithPages(exam: RenderedExam, pages: InputFile[], deps: PipelineDeps, layout: Layout): Promise<Result<{ readings: ReadingSet; pages: (InputFile | undefined)[] }>> {
  const placed = await place(exam, pages);
  if (placed.error !== null) return placed;
  const { images, report, pageForUpload } = placed.data;

  const prompt = await loadPrompt("read-page", 4);
  const { model, temperature } = deps.models.read;
  const identified = pageForUpload.flatMap((page, upload) => (page === null ? [] : [{ page, upload }]));
  const pageReadings = await mapLimit(identified, CONCURRENCY, async ({ page, upload }): Promise<Result<Reading[]>> => {
    const numbers = new Set(exam.layout_manifest.pages[page - 1]!.questions.map((q) => q.number));
    const questions = exam.questions.filter((q) => numbers.has(q.number));
    const result = await deps.llm.structured({
      role: "read",
      model,
      temperature,
      system: prompt.text,
      user: [
        { type: "text", text: `This is page ${page} of ${report.expected_pages}. Questions printed on it:\n${questions.map((q) => describeQuestion(q, exam, layout)).join("\n")}` },
        { type: "image", data_url: `data:image/png;base64,${Buffer.from(images[upload]!).toString("base64")}` },
      ],
      schema: PageReadingSchema,
      schema_name: "page_reading",
      prompt_version: prompt.version,
    });
    if (result.error !== null) return err(`Could not read page ${page}: ${result.error}`, result.status);
    // Keep only the questions printed on this page, the first reading of each.
    const byNumber = new Map<number, RawReading>();
    for (const raw of result.data.value.questions) if (numbers.has(raw.number) && !byNumber.has(raw.number)) byNumber.set(raw.number, raw);
    return ok(questions.flatMap((q) => (byNumber.has(q.number) ? [settle(q, byNumber.get(q.number)!, page)] : [])));
  });

  const readings = new Map<number, Reading>();
  for (const result of pageReadings) {
    if (result.error !== null) return result;
    for (const reading of result.data) readings.set(reading.number, reading);
  }

  const parsed = ReadingSetSchema.safeParse({
    schema_version: 1,
    exam_id: exam.id,
    page_report: report,
    readings: exam.questions.map((q) => readings.get(q.number) ?? unreadable(q.number, 0, null)),
  });
  if (!parsed.success) return err(`readSubmission built an invalid reading set: ${z.prettifyError(parsed.error)}`, 500);
  return ok({ readings: parsed.data, pages: asPageImages(exam, placed.data) });
}
