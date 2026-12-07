import path from "node:path";
import { z } from "zod";
import { MIN_SOURCE_WORDS, wordCount } from "@/lib/extract/chunk";
import { VISION_MIMES } from "@/lib/extract/image-text";
import { docxParagraphs } from "@/lib/extract/office";
import { pdfPageCount } from "@/lib/extract/pdf";
import { readPdfPages } from "@/lib/extract/pdf-pages";
import type { ChatPart } from "@/lib/openrouter/client";
import { loadPrompt } from "@/lib/prompts/load";
import { StyleProfileDraftSchema, StyleProfileSchema, sectionPoints } from "@/lib/schemas";
import type { StyleProfile } from "@/lib/schemas";
import { Result, err, ok } from "@/lib/utils/result";
import type { InputFile, PipelineDeps } from "./types";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_SAMPLE_PDF_PAGES = 40;
/** "A.", "(B)" and "C)" are printed forms of the labels A, B and C; the renderer adds its own punctuation. */
const bareLabel = (label: string) => label.trim().replace(/^[([]\s*/, "").replace(/\s*[)\].:]+$/, "") || label;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

async function samplePart(sample: InputFile, header: string): Promise<Result<{ parts: ChatPart[]; pdfPages: number }>> {
  const mime = sample.mime.toLowerCase();
  const ext = path.extname(sample.name).toLowerCase();
  if (mime === "application/pdf" || ext === ".pdf") {
    let pages: number;
    try {
      pages = await pdfPageCount(sample.bytes);
    } catch (e) {
      return err(`${sample.name} could not be read as a PDF: ${e instanceof Error ? e.message : String(e)}`, 422);
    }
    if (pages > MAX_SAMPLE_PDF_PAGES) return err(`${sample.name} has ${pages} pages; past exams over ${MAX_SAMPLE_PDF_PAGES} pages are not supported yet`, 413);
    return ok({
      parts: [
        { type: "text", text: header },
        { type: "file", filename: sample.name, data_url: `data:application/pdf;base64,${Buffer.from(sample.bytes).toString("base64")}` },
      ],
      pdfPages: pages,
    });
  }
  if (mime === DOCX_MIME || ext === ".docx") {
    let paragraphs: string[];
    try {
      paragraphs = await docxParagraphs(sample.bytes);
    } catch (e) {
      return err(`${sample.name} could not be read as a Word document: ${e instanceof Error ? e.message : String(e)}`, 422);
    }
    const text = paragraphs.join("\n");
    if (wordCount(text) < MIN_SOURCE_WORDS) return err(`${sample.name} has almost no readable text; it cannot show a test's style`, 422);
    return ok({ parts: [{ type: "text", text: `${header}\n${text}` }], pdfPages: 0 });
  }
  if (VISION_MIMES.has(mime)) {
    return ok({
      parts: [
        { type: "text", text: header },
        { type: "image", data_url: `data:${mime};base64,${Buffer.from(sample.bytes).toString("base64")}` },
      ],
      pdfPages: 0,
    });
  }
  return err(`${sample.name}: samples of type ${sample.mime} are not supported. Use PDFs, Word documents (.docx) or pictures (PNG, JPEG).`, 415);
}

/**
 * Reads the style of past tests in one model call, then fixes what code owns:
 * the schema version, the sample names, and totals (an estimated total is the sum of slot points).
 */
export async function extractStyle(samples: InputFile[], deps: PipelineDeps): Promise<Result<StyleProfile>> {
  if (samples.length === 0) return err("Add at least one sample test", 400);

  const read: { parts: ChatPart[]; pdfPages: number }[] = [];
  for (const [i, sample] of samples.entries()) {
    const part = await samplePart(sample, `Sample ${i + 1}: ${sample.name}`);
    if (part.error !== null) return part;
    read.push(part.data);
  }
  // All samples go in one call. A service that limits PDF pages per request (Azure) gets, in sample order, the PDFs that
  // still fit as pages; the rest go in as text read page by page (20 pages per call, the same reads the past-question
  // step makes, so the call cache shares them).
  const limit = deps.llm.pdfPagesPerRequest;
  const user: ChatPart[] = [];
  let pagesSent = 0;
  for (const [i, sample] of samples.entries()) {
    const part = read[i]!;
    if (limit === undefined || part.pdfPages === 0 || pagesSent + part.pdfPages <= limit) {
      user.push(...part.parts);
      pagesSent += part.pdfPages;
      continue;
    }
    const pages = await readPdfPages(sample, deps);
    if (pages.error !== null) return err(`Could not read ${sample.name} page by page: ${pages.error}`, pages.status);
    const body = pages.data.map((p) => `--- page ${p.page} ---\n${p.text}`).join("\n");
    user.push({ type: "text", text: `Sample ${i + 1}: ${sample.name} (given as the text of its ${part.pdfPages} pages, read page by page; layout is not shown)\n${body}` });
  }

  const prompt = await loadPrompt("extract-style", 3);
  const { model, temperature } = deps.models.extract;
  const result = await deps.llm.structured({
    role: "extract",
    model,
    temperature,
    system: prompt.text,
    user,
    schema: StyleProfileDraftSchema,
    schema_name: "style_profile",
    prompt_version: prompt.version,
    max_tokens: 16000,
  });
  if (result.error !== null) return err(`Could not read the style of the samples: ${result.error}`, result.status);
  const draft = result.data.value;

  // Totals are computed in code. The model's own notes on the total are replaced by code's.
  const sum = round(draft.sections.reduce((total, s) => total + sectionPoints(s), 0));
  const disagreements = draft.disagreements.filter((d) => d.field !== "total_points");
  let total_points = draft.total_points;
  if (total_points.provenance === "estimated") total_points = { value: sum, provenance: "estimated" };
  else if (Math.abs(total_points.value - sum) > 1e-6) {
    disagreements.push({ field: "total_points", values: [String(total_points.value), String(sum)], resolution: "kept the stated total" });
  }

  const parsed = StyleProfileSchema.safeParse({
    ...draft,
    question_types: draft.question_types.map((t) => (t.options ? { ...t, options: { ...t.options, labels: t.options.labels.map(bareLabel) } } : t)),
    schema_version: 2,
    total_points,
    disagreements,
    source_samples: samples.map((s) => s.name),
  });
  if (!parsed.success) return err(`The extracted style profile is not consistent: ${z.prettifyError(parsed.error)}`, 502);
  return ok(parsed.data);
}
