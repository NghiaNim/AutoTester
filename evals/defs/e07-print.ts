import { skippedNotes } from "../lib/exam-set";
import { screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { qrSvg } from "@/lib/render/qr";
import { Blocked, EvalDef, every } from "../lib/types";
import { keyLeaks, layoutProblems, leftoverMarkup, pageCountProblems, pageSizeProblems, printedText, qrProblems } from "../lib/print-checks";

export const e07: EvalDef = {
  id: "E7",
  title: "Print-ready PDF",
  kind: "gate",
  milestone: "M4",
  // Offline scope: API responses before submission are not checked here (no web app yet); E12 covers them on the app.
  measure:
    "Page size, and the PDF's page count equal to the layout manifest's; QR decodes from a 150 dpi image of every page; leftover markup; clipped, overlapping or split content; AnswerKey content in the student PDF or the student exam JSON. AnswerKey content in API responses before submission is not measured offline (covered by E12 on the app).",
  bar: "Every exam passes every check. Zero leaks.",

  async run(ctx) {
    const set = await ctx.examSet();
    const entries = set.entries;
    const failures: string[] = skippedNotes(set);
    let sizeOk = 0;
    let countOk = 0;
    let qrOk = 0;
    let markupOk = 0;
    let layoutOk = 0;
    let leakFree = 0;

    for (const entry of entries) {
      const label = `${entry.pack.manifest.id}/${entry.form}/v${entry.generation}`;
      const { exam, style } = entry;
      const manifest = exam.layout_manifest;
      const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
      const html = examHtml(exam, style.layout, { pages: pagesFromManifest(exam, manifest), qr });

      const checked = await withChrome(async (browser) => ({
        pngs: await screenshotPages(html, 150, browser),
        text: await printedText(html, browser),
        layout: await layoutProblems(html, browser),
      }));
      if (checked.error !== null) throw new Blocked("stage_failed", `${label}: ${checked.error}`);
      const { pngs, text, layout } = checked.data;

      const record = (problems: string[], what: string): boolean => {
        failures.push(...problems.map((p) => `${label}: ${what}: ${p}`));
        return problems.length === 0;
      };
      if (record(await pageSizeProblems(entry.pdf, style.layout.paper_size), "page size")) sizeOk += 1;
      if (record(await pageCountProblems(entry.pdf, manifest.page_count), "page count")) countOk += 1;
      if (record(await qrProblems(pngs, exam), "QR")) qrOk += 1;
      if (record(leftoverMarkup(text), "leftover markup")) markupOk += 1;
      if (record(layout, "layout")) layoutOk += 1;
      if (record(keyLeaks(exam, entry.key, text), "leak")) leakFree += 1;
    }

    return {
      measures: [
        every("exams with every page the right size", sizeOk, entries.length),
        every("exams whose PDF page count equals the layout manifest's", countOk, entries.length),
        every("exams whose QR decodes on every page", qrOk, entries.length),
        every("exams with no leftover markup", markupOk, entries.length),
        every("exams with no clipped, overlapping or split content", layoutOk, entries.length),
        every("exams with zero answer-key leaks", leakFree, entries.length),
      ],
      failures,
    };
  },
};
