import { describe, expect, it } from "vitest";
import { renderExam } from "@/lib/pipeline";
import { chromePath, screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { decodeQr, qrPayload, qrSvg } from "@/lib/render/qr";
import { RenderedExamSchema } from "@/lib/schemas";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

describe.skipIf(chromePath() === null)("renderExam in Chrome", () => {
  it(
    "prints a paginated Letter PDF whose every page carries its QR code",
    async () => {
      const exam = mcExam(20);
      const result = await renderExam(exam, LETTER_LAYOUT);
      expect(result.error).toBeNull();
      const { pdf, exam: rendered } = result.data!;
      RenderedExamSchema.parse(rendered);

      expect(Buffer.from(pdf.slice(0, 4)).toString("latin1")).toBe("%PDF");
      const manifest = rendered.layout_manifest;
      expect(manifest.unit).toBe("pt");
      expect(manifest.page_count).toBeGreaterThanOrEqual(2);
      expect(Buffer.from(pdf).toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(manifest.page_count);

      const numbers = manifest.pages.flatMap((p) => p.questions.map((q) => q.number));
      expect(numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      for (const page of manifest.pages) {
        expect(page.qr_payload).toBe(qrPayload(exam.id, page.page, manifest.page_count));
        for (const q of page.questions) {
          expect(q.answer_boxes.length).toBeGreaterThan(0);
          for (const box of q.answer_boxes) {
            expect(box.x + box.width).toBeLessThanOrEqual(612);
            expect(box.y + box.height).toBeLessThanOrEqual(792);
          }
        }
      }

      // The same pages, rebuilt from the manifest, carry decodable QR codes.
      const pages = pagesFromManifest(rendered, manifest);
      const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
      const shots = await withChrome((browser) => screenshotPages(examHtml(rendered, LETTER_LAYOUT, { pages, qr }), 150, browser));
      expect(shots.error).toBeNull();
      expect(shots.data).toHaveLength(manifest.page_count);
      for (const [i, png] of shots.data!.entries()) expect(await decodeQr(png)).toBe(qrPayload(exam.id, i + 1, manifest.page_count));
    },
    120_000,
  );
});
