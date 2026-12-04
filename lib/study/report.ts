import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { answerLine } from "@/lib/render/key-html";
import { escapeHtml, questionLabel, renderMarkdown, styles } from "@/lib/render/exam-html";
import { formatPoints } from "@/lib/schemas";
import type { AnswerKey, ExamQuestion, GradeReport, MaterialSet, QuestionGrade, Reading, ReadingSet, RenderedExam, StyleProfile } from "@/lib/schemas";

/** A reading the reader was less sure of than this is flagged for the student to check against their paper. */
export const LOW_CONFIDENCE = 0.6;

type Layout = StyleProfile["layout"];
export type ReportInput = {
  exam: RenderedExam;
  key: AnswerKey;
  readings: ReadingSet;
  report: GradeReport;
  materials: MaterialSet;
  /** The chunks the mock's questions cite (the mock's own sources.json); without it the current materials' chunks are used. */
  sources?: MaterialSet["chunks"];
  /** The exam's layout, so questions are labelled as printed; without it they read "Question N". */
  layout?: Layout;
};

const fraction = (earned: number, max: number) => `${formatPoints(earned)} / ${formatPoints(max)}`;
const plain = (type: string) => type.replace(/_/g, " ");

/** The question's printed label ("1.", "Question 2:", "Q3)") as a name: punctuation dropped, and "Question" added when it is only a number. */
function labelOf(q: ExamQuestion, input: ReportInput): string {
  const printed = (input.layout ? questionLabel(q, input.exam, input.layout) : String(q.number)).replace(/[\s.:)]+$/, "");
  return /[A-Za-z]/.test(printed) ? printed : `Question ${printed}`;
}

type Source = { file: string; at: number; label: string };

/** Where a question's source chunks came from; topic lists have no page to review. */
function sourcesOf(q: ExamQuestion, chunks: MaterialSet["chunks"]): Source[] {
  const found: Source[] = [];
  for (const id of q.source_chunk_ids) {
    const source = chunks.find((c) => c.id === id)?.source;
    if (!source || source.kind === "topic_list") continue;
    if (source.kind === "url") found.push({ file: source.url, at: 0, label: source.url });
    else if (source.slide !== null) found.push({ file: source.file, at: source.slide, label: `${source.file}, slide ${source.slide}` });
    else if (source.page !== null) found.push({ file: source.file, at: source.page, label: `${source.file}, p. ${source.page}` });
    else found.push({ file: source.file, at: 0, label: source.file });
  }
  return found;
}

function reviewList(input: ReportInput, lost: QuestionGrade[]): string {
  const byLabel = new Map<string, Source>();
  for (const g of lost) {
    const q = input.exam.questions.find((x) => x.number === g.number);
    if (q) for (const s of sourcesOf(q, input.sources ?? input.materials.chunks)) byLabel.set(s.label, s);
  }
  const sorted = [...byLabel.values()].sort((a, b) => a.file.localeCompare(b.file) || a.at - b.at);
  if (sorted.length === 0) return "";
  return `<section class="summary"><h2>Review these pages</h2><p>Questions that lost points drew on:</p><ul>${sorted.map((s) => `<li>${escapeHtml(s.label)}</li>`).join("")}</ul></section>`;
}

function pageNotices(input: ReportInput): string {
  const { page_report: pr } = input.readings;
  const questionsOn = (page: number) => (input.exam.layout_manifest.pages[page - 1]?.questions ?? []).map((l) => input.exam.questions.find((q) => q.number === l.number)).filter((q): q is ExamQuestion => q !== undefined);
  const items: string[] = [];
  for (const page of pr.missing) {
    const held = questionsOn(page).map((q) => labelOf(q, input));
    items.push(`<li><b>Page ${page} of ${pr.expected_pages} is missing.</b> ${held.length > 0 ? `It held ${held.map(escapeHtml).join(", ")}, which ${held.length > 1 ? "were" : "was"} not read and score${held.length > 1 ? "" : "s"} 0.` : "No questions are printed on it."}</li>`);
  }
  for (const page of pr.duplicate) {
    const held = questionsOn(page).map((q) => labelOf(q, input));
    items.push(`<li><b>Page ${page} was handed in more than once (a duplicate).</b> Only the first copy was read${held.length > 0 ? `; it held ${held.map(escapeHtml).join(", ")}` : ""}.</li>`);
  }
  for (const f of pr.foreign) items.push(`<li><b>Photo ${f.upload_index + 1} was not used:</b> ${escapeHtml(f.reason)}.</li>`);
  return items.length === 0 ? "" : `<section class="notice"><h2>Check your photos</h2><ul>${items.join("")}</ul></section>`;
}

function breakdownTable(title: string, rows: { label: string; points: number; max_points: number }[]): string {
  if (rows.length === 0) return "";
  return `<table class="breakdown"><caption>${escapeHtml(title)}</caption>${rows.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td class="num">${fraction(r.points, r.max_points)}</td></tr>`).join("")}</table>`;
}

function breakdowns(input: ReportInput): string {
  const { exam, materials, report } = input;
  const rows = new Map<string, Map<string, { points: number; max_points: number }>>([["section", new Map()], ["unit", new Map()], ["type", new Map()]]);
  const add = (kind: string, label: string, g: QuestionGrade) => {
    const table = rows.get(kind)!;
    const row = table.get(label) ?? { points: 0, max_points: 0 };
    table.set(label, { points: row.points + g.points, max_points: row.max_points + g.max_points });
  };
  for (const g of report.questions) {
    const q = exam.questions.find((x) => x.number === g.number);
    if (!q) continue;
    add("section", exam.sections.find((s) => s.id === q.section_id)?.title || "Section", g);
    add("unit", materials.topics.find((t) => t.id === q.topic_id)?.unit ?? "Other", g);
    add("type", plain(q.type), g);
  }
  const table = (title: string, kind: string) => breakdownTable(title, [...rows.get(kind)!].map(([label, r]) => ({ label, ...r })));
  return `<section class="summary"><h2>Results</h2>${table("By section", "section")}${table("By unit (current units)", "unit")}${table("By question type", "type")}</section>`;
}

function yourAnswer(q: ExamQuestion, reading: Reading | undefined): string {
  if (!reading || reading.page === null) return `<p class="note">This page was not handed in, so nothing was read.</p>`;
  if (reading.state === "blank") return `<p class="note">You left this blank.</p>`;
  if (reading.state === "unreadable") return `<p class="note">Your writing here could not be read.</p>`;
  const chosen = reading.selected_option;
  const optionText = chosen ? q.options?.find((o) => o.label === chosen)?.text_md : undefined;
  const choice = chosen ? `<p>Chosen option: <b>${escapeHtml(chosen)}</b>${optionText ? ` ${renderMarkdown(optionText, true)}` : ""}</p>` : "";
  const text = reading.transcription ? `<div class="written">${escapeHtml(reading.transcription)}</div>` : "";
  return choice + text;
}

function criteriaHtml(g: QuestionGrade, entry: AnswerKey["entries"][number] | undefined): string {
  if (g.criteria.length === 0) return "";
  // The grade lists criteria in the rubric's order, so the k-th one belongs to the k-th rubric mark's part.
  const marks = entry?.rubric ? (entry.rubric.kind === "criteria" ? entry.rubric.criteria : entry.rubric.steps) : [];
  return `<ul class="criteria">${g.criteria
    .map((c, i) => `<li><b>${fraction(c.points_earned, c.points_possible)}</b>${marks[i]?.part ? ` <span class="part">${escapeHtml(marks[i]!.part!)}</span>` : ""} ${renderMarkdown(c.criterion_name, true)}${c.level ? ` (${escapeHtml(c.level)})` : ""}: ${escapeHtml(c.reasoning)}</li>`)
    .join("")}</ul>`;
}

function questionHtml(input: ReportInput, q: ExamQuestion, g: QuestionGrade): string {
  const reading = input.readings.readings.find((r) => r.number === q.number);
  const entry = input.key.entries.find((e) => e.number === q.number);
  // An unreadable answer always needs the student's eyes, however sure the reader was that it could not be read.
  const doubtful = reading !== undefined && reading.page !== null && (reading.state === "unreadable" || reading.confidence < LOW_CONFIDENCE);
  const flag = doubtful ? ` <span class="flag">check this reading</span>` : "";
  const answer = entry ? answerLine(q, entry) : "";
  const solution = g.correct_solution_md.trim();
  return `<section class="result ${g.points >= g.max_points ? "full" : g.points > 0 ? "partial" : "none"}"><h3>${escapeHtml(labelOf(q, input))} <span class="pts">${fraction(g.points, g.max_points)}</span>${flag}</h3>
<div class="prompt">${renderMarkdown(q.prompt_md)}${(q.parts ?? []).map((p) => `<p class="part-prompt"><b>${escapeHtml(p.label)}</b> ${renderMarkdown(p.prompt_md, true)}</p>`).join("")}</div>
<div class="yours"><b>What was read from your paper</b>${yourAnswer(q, reading)}</div>
<div class="feedback"><b>Feedback</b><p>${escapeHtml(g.feedback)}</p>${criteriaHtml(g, entry)}</div>
<div class="correct"><b>Correct solution</b>${answer ? `<p>${answer}</p>` : ""}${solution ? `<div>${renderMarkdown(solution)}</div>` : ""}</div></section>`;
}

let katexInline: string | null = null;

/** KaTeX's stylesheet with its fonts inlined as woff2 data URIs, so the report needs nothing from disk or the network. */
function inlineKatexCss(): string {
  if (katexInline !== null) return katexInline;
  const dir = path.dirname(createRequire(import.meta.url).resolve("katex"));
  const css = readFileSync(path.join(dir, "katex.min.css"), "utf8");
  katexInline = css
    .replace(/url\(fonts\/([^)]+?)\.woff2\) format\("woff2"\)/g, (_m, name: string) => `url(data:font/woff2;base64,${readFileSync(path.join(dir, "fonts", `${name}.woff2`)).toString("base64")}) format("woff2")`)
    .replace(/,url\(fonts\/[^)]+\) format\("(?:woff|truetype)"\)/g, "");
  return katexInline;
}

const CSS = `
@page { margin: 54px; }
.page-wrap { max-width: 760px; margin: 0 auto; padding: 24px 16px; }
h1 { font-size: 24px; margin: 0 0 4px; }
h2 { font-size: 18px; margin: 20px 0 6px; }
h3 { font-size: 16px; margin: 0 0 6px; }
.total { font-size: 20px; margin: 0 0 12px; }
.notice { border: 2px solid #b45309; background: #fff7ed; padding: 4px 14px; margin: 12px 0; }
.summary table { border-collapse: collapse; margin: 6px 24px 10px 0; display: inline-table; vertical-align: top; min-width: 220px; }
.summary caption { text-align: left; font-weight: bold; padding-bottom: 2px; }
.summary td { padding: 2px 12px 2px 0; border-bottom: 1px solid #ddd; }
td.num { text-align: right; white-space: nowrap; }
.section-title { font-size: 18px; margin: 22px 0 6px; border-bottom: 2px solid #333; }
.result { break-inside: avoid-page; border-left: 5px solid #999; padding: 4px 0 4px 12px; margin: 0 0 16px; }
.result.full { border-color: #15803d; } .result.partial { border-color: #ca8a04; } .result.none { border-color: #b91c1c; }
.result .pts { font-weight: normal; margin-left: 8px; }
.flag { background: #fde68a; padding: 1px 6px; font-size: 13px; font-weight: bold; margin-left: 8px; }
.result > div { margin: 0 0 6px; }
.result p { margin: 2px 0; }
.written { white-space: pre-wrap; font-family: "Bradley Hand", "Noteworthy", "Marker Felt", cursive; color: #1b2f8a; font-size: 17px; }
.note { font-style: italic; }
.criteria { margin: 2px 0; padding-left: 20px; }
.correct { background: #f4f4f4; padding: 4px 10px; }
`;

/** The graded mock as one self-contained page for the student: total, results by section, unit and type, what was read, feedback and the correct solution. */
export function reportHtml(input: ReportInput): string {
  const { exam, report } = input;
  const title = `${exam.title} — Results`;
  const gradeOf = new Map(report.questions.map((g) => [g.number, g]));
  const lost = report.questions.filter((g) => g.points < g.max_points);
  let section: string | null = null;
  const body = exam.questions
    .map((q) => {
      const g = gradeOf.get(q.number);
      if (!g) return "";
      const head = q.section_id !== section ? exam.sections.find((s) => s.id === q.section_id)?.title : undefined;
      section = q.section_id;
      return (head ? `<h2 class="section-title">${escapeHtml(head)}</h2>` : "") + questionHtml(input, q, g);
    })
    .join("");
  const percent = report.max_points > 0 ? Math.round((report.total_points / report.max_points) * 100) : 0;
  const css = `${styles(input.layout?.paper_size ?? "letter")}${CSS}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:"><title>${escapeHtml(title)}</title><style>${inlineKatexCss()}</style><style>${css}</style></head><body><div class="page-wrap"><h1>${escapeHtml(title)}</h1><p class="total">Total: <b>${fraction(report.total_points, report.max_points)}</b> (${percent}%)</p>${pageNotices(input)}${breakdowns(input)}${reviewList(input, lost)}<section><h2 class="section-title">Your answers, question by question</h2>${body}</section></div></body></html>`;
}
