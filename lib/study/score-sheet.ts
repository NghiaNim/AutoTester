import { escapeHtml, questionLabel } from "@/lib/render/exam-html";
import type { Layout } from "@/lib/render/exam-html";
import type { RenderedExam } from "@/lib/schemas";
import { formatPoints } from "@/lib/schemas";

export type SheetRow = { question: string; part: string; max_points: number };

/** One row per question, or per part for a question with parts, labelled as the printed exam labels them. */
export function sheetRows(exam: RenderedExam, layout: Layout): SheetRow[] {
  return exam.questions.flatMap((q) => {
    const question = questionLabel(q, exam, layout);
    return q.parts ? q.parts.map((p) => ({ question, part: p.label, max_points: p.points })) : [{ question, part: "", max_points: q.points }];
  });
}

const cell = (v: string | number) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** The CSV the owner fills in: your_points and notes are left empty. */
export function sheetCsv(rows: SheetRow[]): string {
  const lines = [["question", "part", "max_points", "your_points", "notes"], ...rows.map((r) => [r.question, r.part, r.max_points, "", ""])];
  return lines.map((l) => l.map(cell).join(",") + "\r\n").join("");
}

/** A printable table with a blank "Your points" and "Notes" column and a total row. */
export function sheetHtml(exam: RenderedExam, rows: SheetRow[]): string {
  const paper = exam.layout_manifest.paper_size === "a4" ? "A4" : "Letter";
  const body = rows
    .map((r) => `<tr><td>${escapeHtml(r.question)}</td><td>${escapeHtml(r.part)}</td><td class="n">${formatPoints(r.max_points)}</td><td></td><td></td></tr>`)
    .join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Score sheet</title><style>
@page { size: ${paper}; margin: 0.7in; }
body { font-family: Helvetica, Arial, sans-serif; font-size: 12pt; color: #111; }
h1 { font-size: 16pt; margin: 0 0 4pt; } p { margin: 0 0 12pt; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #444; padding: 6pt 8pt; height: 20pt; text-align: left; }
th { background: #eee; } td.n, th.n { text-align: right; width: 70pt; } tr { break-inside: avoid; }
tfoot td { font-weight: bold; }
</style></head><body>
<h1>Score sheet: ${escapeHtml(exam.title)}</h1>
<p>Date marked: ______________ &nbsp; Mark your own paper, write each score in "Your points", then add them up.</p>
<table><thead><tr><th>Question</th><th>Part</th><th class="n">Max points</th><th class="n">Your points</th><th>Notes</th></tr></thead>
<tbody>${body}</tbody>
<tfoot><tr><td colspan="2">Total</td><td class="n">${formatPoints(exam.total_points)}</td><td></td><td></td></tr></tfoot></table>
</body></html>`;
}
