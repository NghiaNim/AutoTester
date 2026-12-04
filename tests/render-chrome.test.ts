import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { renderExam } from "@/lib/pipeline";
import { chromePath, screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { decodeQr, qrPayload, qrSvg } from "@/lib/render/qr";
import { ExamSchema, RenderedExamSchema } from "@/lib/schemas";
import type { Exam } from "@/lib/schemas";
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

/** Multi-section v2 exam: `sizes[i]` questions in section i; every third question has two box parts (i) 3 + (ii) 4. */
function sectionedExam(sizes: number[], opts: { parts?: boolean; general_instructions?: string } = {}): Exam {
  const parts = opts.parts ?? true;
  let n = 0;
  const questions = sizes.flatMap((size, s) =>
    Array.from({ length: size }, () => {
      n += 1;
      const withParts = parts && n % 3 === 0;
      return {
        number: n,
        section_id: `s${s + 1}`,
        type: withParts ? "worked_problem" : "multiple_choice",
        prompt_md: `Stem ${n}: explain the idea behind item ${n} of the unit in a few sentences.`,
        options: withParts ? null : ["A", "B", "C", "D"].map((label) => ({ label, text_md: `Option ${label} for ${n}` })),
        matching: null,
        parts: withParts
          ? [
              { label: "(i)", prompt_md: `PART-I-PROMPT-${n} state the definition`, points: 3 },
              { label: "(ii)", prompt_md: `PART-II-PROMPT-${n} give an example`, points: 4 },
            ]
          : null,
        points: withParts ? 7 : 1,
        answer_space: withParts ? { kind: "box", lines: 8 } : { kind: "mark_option", lines: 0 },
        topic_id: "t1",
        source_chunk_ids: [],
      };
    }),
  );
  return ExamSchema.parse({
    schema_version: 1,
    id: "ex-parts1",
    title: "Parts quiz",
    version: 1,
    general_knowledge: false,
    time_limit_minutes: 60,
    general_instructions: opts.general_instructions ?? "",
    total_points: questions.reduce((t, q) => t + q.points, 0),
    sections: sizes.map((_, s) => ({ id: `s${s + 1}`, title: `Section ${s + 1}`, instructions: "" })),
    questions,
  });
}

describe.skipIf(chromePath() === null)("renderExam with parts in Chrome", () => {
  it(
    "the manifest records one box per part, labelled (i) and (ii)",
    async () => {
      const exam = sectionedExam([3]);
      const result = await renderExam(exam, { ...LETTER_LAYOUT, part_points: "with_question" });
      expect(result.error).toBeNull();
      const questions = result.data!.exam.layout_manifest.pages.flatMap((p) => p.questions);
      const withParts = questions.find((q) => q.number === 3)!;
      expect(withParts.answer_boxes.map((b) => b.part)).toEqual(["(i)", "(ii)"]);
      const [one, two] = withParts.answer_boxes;
      expect(two!.y).toBeGreaterThan(one!.y);
      expect(Math.abs(one!.height - two!.height)).toBeLessThan(1);
      expect(one!.width).toBeCloseTo(two!.width, 0);
      // a question without parts still has a single unlabelled box
      expect(questions.find((q) => q.number === 1)!.answer_boxes.map((b) => b.part)).toEqual([null]);
    },
    120_000,
  );

  it(
    "no page overflows with a 40-question, 4-section exam with parts",
    async () => {
      const exam = sectionedExam([10, 10, 10, 10]);
      expect(exam.questions).toHaveLength(40);
      const layout = { ...LETTER_LAYOUT, numbering: "per_section" as const, part_points: "with_parts" as const };
      const result = await renderExam({ ...exam, general_instructions: "Read every question. Answer in the space provided. ".repeat(3) }, layout);
      expect(result.error).toBeNull();
      const rendered = result.data!.exam;
      const manifest = rendered.layout_manifest;
      expect(manifest.pages.flatMap((p) => p.questions).map((q) => q.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
      const pages = pagesFromManifest(rendered, manifest);
      const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
      const html = examHtml(rendered, layout, { pages, qr });
      const overflow = await withChrome(async (browser) => {
        const dir = await mkdtemp(path.join(tmpdir(), "mts-overflow-"));
        const page = await browser.newPage();
        try {
          const file = path.join(dir, "page.html");
          await writeFile(file, html, "utf8");
          await page.setViewport({ width: 900, height: 1200 });
          await page.goto(pathToFileURL(file).href, { waitUntil: "load" });
          await page.evaluate("document.fonts.ready.then(() => true)");
          return (await page.evaluate(
            `[...document.querySelectorAll(".page-body")].map((el, i) => ({ page: i + 1, scroll: el.scrollHeight, client: el.clientHeight }))`,
          )) as { page: number; scroll: number; client: number }[];
        } finally {
          await page.close().catch(() => undefined);
          await rm(dir, { recursive: true, force: true });
        }
      });
      expect(overflow.error).toBeNull();
      expect(overflow.data).toHaveLength(manifest.page_count);
      for (const p of overflow.data!) expect(p.scroll, `page ${p.page} overflows`).toBe(p.client);
    },
    180_000,
  );
});
