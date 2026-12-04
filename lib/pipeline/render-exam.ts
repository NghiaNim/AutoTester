import { z } from "zod";
import { boxesPerPage, measureBlocks, printPdf, withChrome } from "@/lib/render/chrome";
import { bodyHeight, examBlocks, examHtml } from "@/lib/render/exam-html";
import { keyHtml } from "@/lib/render/key-html";
import { paginate } from "@/lib/render/paginate";
import { qrPayload, qrSvg } from "@/lib/render/qr";
import { RenderedExamSchema } from "@/lib/schemas";
import type { AnswerKey, Exam, MaterialSet, RenderedExam, StyleProfile } from "@/lib/schemas";
import { Result, err, ok } from "@/lib/utils/result";

export type RenderedPdf = { pdf: Uint8Array; exam: RenderedExam };

/**
 * Measures every block in Chrome, packs them into pages, prints the PDF with a QR code on every page,
 * and records where each answer area sits. Takes no AnswerKey, so the student PDF cannot leak one.
 */
export async function renderExam(exam: Exam, layout: StyleProfile["layout"]): Promise<Result<RenderedPdf>> {
  const blocks = examBlocks(exam);
  const rendered = await withChrome(async (browser) => {
    const measured = await measureBlocks(examHtml(exam, layout, {}), browser);
    if (measured.blocks.length !== blocks.length) throw new Error(`measured ${measured.blocks.length} blocks, expected ${blocks.length}`);
    const room = bodyHeight(layout.paper_size);
    const pages = paginate(
      blocks.map((b, i) => ({ height: measured.blocks[i]!, keepWithNext: b.keepWithNext })),
      { first: room - measured.header, rest: room },
    );
    const payloads = pages.map((_, i) => qrPayload(exam.id, i + 1, pages.length));
    const html = examHtml(exam, layout, { pages, qr: await Promise.all(payloads.map(qrSvg)) });
    const pdf = await printPdf(html, browser);
    const boxes = await boxesPerPage(html, browser);
    return { pdf, payloads, boxes };
  });
  if (rendered.error !== null) return rendered;

  const { pdf, payloads, boxes } = rendered.data;
  const parsed = RenderedExamSchema.safeParse({
    ...exam,
    layout_manifest: {
      paper_size: layout.paper_size,
      unit: "pt",
      page_count: payloads.length,
      pages: payloads.map((qr_payload, i) => ({ page: i + 1, qr_payload, questions: boxes[i] ?? [] })),
    },
  });
  if (!parsed.success) return err(`renderExam built an invalid layout manifest: ${z.prettifyError(parsed.error)}`, 500);
  return ok({ pdf, exam: parsed.data });
}

/** The teacher's answer-key PDF: correct answers, solutions, rubrics, common mistakes and where each question came from. */
export async function renderAnswerKey(
  exam: Exam,
  key: AnswerKey,
  sources: MaterialSet["chunks"] | null,
  layout: StyleProfile["layout"],
): Promise<Result<{ pdf: Uint8Array }>> {
  const printed = await withChrome((browser) => printPdf(keyHtml(exam, key, sources, layout), browser));
  if (printed.error !== null) return printed;
  return ok({ pdf: printed.data });
}
