import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import katex from "katex";
import { Marked } from "marked";
import type { Exam, ExamQuestion, LayoutManifest, PaperSize, StyleProfile } from "@/lib/schemas";

/** Page geometry in CSS px (96 per inch). */
export const PAGE_SIZE: Record<PaperSize, { width: number; height: number }> = {
  letter: { width: 816, height: 1056 },
  a4: { width: 794, height: 1123 },
};
export const PAGE_MARGIN = 72;
export const FOOTER_HEIGHT = 80;
const LINE_HEIGHT = 28;

/** Height available for the exam's blocks on one page. */
export function bodyHeight(paper: PaperSize): number {
  return PAGE_SIZE[paper].height - 2 * PAGE_MARGIN - FOOTER_HEIGHT;
}

export type Layout = StyleProfile["layout"];
export type Marks = Record<
  number,
  {
    /** The option circled. */
    option?: string;
    /** An option circled first, then struck through: a changed answer. */
    crossed?: string;
    /** Handwriting in the answer area (the first row when the question has parts). */
    text?: string;
    /** Handwriting per part label, each written in that part's own row. */
    parts?: Record<string, string>;
  }
>;
export type ExamHtmlOptions = {
  /** Block indices per page. Without it the blocks are laid out in one column for measuring. */
  pages?: number[][];
  /** One QR code SVG per page. */
  qr?: string[];
  /** Simulated pen marks: a circled option and/or handwriting in the answer area. */
  marks?: Marks;
  /** The font family the handwriting is written in; without it, the default list in `styles`. */
  handwritingFont?: string;
};

/** One unit of pagination: a section header (kept with the question after it) or a question. */
export type ExamBlock = { kind: "section" | "question"; keepWithNext: boolean; section_id: string; question: number };

export function examBlocks(exam: Exam): ExamBlock[] {
  const blocks: ExamBlock[] = [];
  let section: string | null = null;
  for (const q of exam.questions) {
    if (q.section_id !== section) {
      section = q.section_id;
      blocks.push({ kind: "section", keepWithNext: true, section_id: q.section_id, question: q.number });
    }
    blocks.push({ kind: "question", keepWithNext: false, section_id: q.section_id, question: q.number });
  }
  return blocks;
}

/** Rebuilds renderExam's page split from a layout manifest; each section header sits on its first question's page. */
export function pagesFromManifest(exam: Exam, manifest: LayoutManifest): number[][] {
  const pageOf = new Map<number, number>();
  manifest.pages.forEach((p, i) => p.questions.forEach((q) => pageOf.set(q.number, i)));
  const pages: number[][] = manifest.pages.map(() => []);
  examBlocks(exam).forEach((block, index) => {
    const page = pageOf.get(block.question);
    if (page !== undefined) pages[page]!.push(index);
  });
  return pages;
}

export const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Markdown from a model: raw HTML is shown as text and pictures as their alt text, so nothing runs or loads. */
const markdown = new Marked({ async: false, gfm: true });
markdown.use({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ text }) => escapeHtml(text),
  },
});

const MATH = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g;

/** Markdown with LaTeX between `$…$` (inline) or `$$…$$` (display), rendered by KaTeX. */
export function renderMarkdown(source: string, inline = false): string {
  const math: string[] = [];
  const protectedSource = source.replace(MATH, (_match, display: string | undefined, inlineTex: string | undefined) => {
    math.push(katex.renderToString(display ?? inlineTex ?? "", { displayMode: display !== undefined, throwOnError: false, output: "html" }));
    return `MTSMATH${math.length - 1}X`;
  });
  const html = inline ? (markdown.parseInline(protectedSource) as string) : (markdown.parse(protectedSource) as string);
  return html.replace(/MTSMATH(\d+)X/g, (_m, i: string) => math[Number(i)] ?? "");
}

/** katex's own folder. Inside a Next.js server bundle require.resolve gives a module id, not a path; there the app runs from the package root. */
function katexDir(): string {
  const resolved: unknown = createRequire(import.meta.url).resolve("katex");
  return typeof resolved === "string" ? path.dirname(resolved) : path.join(process.cwd(), "node_modules", "katex", "dist");
}

export const katexCss = pathToFileURL(path.join(katexDir(), "katex.min.css")).href;

const pointsText = (points: number) => `(${points} point${points === 1 ? "" : "s"})`;

/** The question's points tag: "(3+4 points)" when its parts are scored with the question, else the total. */
function questionPoints(q: ExamQuestion, layout: Layout): string {
  if (q.parts && layout.part_points === "with_question") {
    const total = q.parts.reduce((sum, p) => sum + p.points, 0);
    return `(${q.parts.map((p) => p.points).join("+")} point${total === 1 ? "" : "s"})`;
  }
  return pointsText(q.points);
}

const partRowAttr = (label: string) => `class="part-row" data-part="${escapeHtml(label)}"`;

export function questionLabel(q: ExamQuestion, exam: Exam, layout: Layout): string {
  const n = layout.numbering === "per_section" ? exam.questions.filter((o) => o.section_id === q.section_id && o.number <= q.number).length : q.number;
  return /\d+/.test(layout.number_format) ? layout.number_format.replace(/\d+/, String(n)) : `${n}.`;
}

/** Whether every question of a section is worth the same, so its header can say "(N points each)". */
function uniformPoints(exam: Exam, sectionId: string): number | null {
  const points = exam.questions.filter((q) => q.section_id === sectionId).map((q) => q.points);
  return points.length > 0 && points.every((p) => p === points[0]) ? points[0]! : null;
}

/** A hand-drawn-looking loop around an option label: not quite closed, slightly tilted. */
function circleMark(seed: number): string {
  const tilt = ((seed * 37) % 11) - 5;
  return `<svg class="mark-circle" viewBox="0 0 40 32" style="transform: rotate(${tilt}deg)" aria-hidden="true"><path d="M21 3 C 33 3, 38 10, 37 17 C 36 26, 26 30, 18 29 C 8 28, 2 22, 3 14 C 4 7, 12 2, 24 4" fill="none" stroke="#1b2f8a" stroke-width="2.2" stroke-linecap="round"/></svg>`;
}

/** A circled option struck through with two strokes: the student's first choice, abandoned. */
function crossedMark(seed: number): string {
  const tilt = ((seed * 53) % 9) - 4;
  return `<svg class="mark-crossed" viewBox="0 0 40 32" style="transform: rotate(${tilt}deg)" aria-hidden="true"><path d="M20 3 C 32 2, 38 9, 37 16 C 36 25, 27 30, 19 29 C 9 28, 3 23, 3 15 C 4 8, 11 3, 23 4" fill="none" stroke="#1b2f8a" stroke-width="2.2" stroke-linecap="round"/><path d="M2 29 L38 3 M3 4 L37 29" fill="none" stroke="#1b2f8a" stroke-width="2.6" stroke-linecap="round"/></svg>`;
}

const handwriting = (text: string) => `<div class="handwriting">${escapeHtml(text)}</div>`;

function answerArea(q: ExamQuestion, mark: Marks[number] | undefined): string {
  const attrs = `class="answer-area __KIND__" data-q="${q.number}" data-part=""`;
  if (q.options) {
    const options = q.options
      .map((o) => `<div class="option"><span class="opt-label">${escapeHtml(o.label)}.${mark?.crossed === o.label ? crossedMark(q.number) : ""}${mark?.option === o.label ? circleMark(q.number) : ""}</span><span class="opt-text">${renderMarkdown(o.text_md, true)}</span></div>`)
      .join("");
    return `<div ${attrs.replace("__KIND__", "options")}>${options}${mark?.text ? handwriting(mark.text) : ""}</div>`;
  }
  let lists = "";
  if (q.matching) {
    const list = (items: { label: string; text_md: string }[]) =>
      `<div class="match-list">${items.map((o) => `<div class="option"><span class="opt-label">${escapeHtml(o.label)}.</span><span class="opt-text">${renderMarkdown(o.text_md, true)}</span></div>`).join("")}</div>`;
    lists = `<div class="matching">${list(q.matching.left)}${list(q.matching.right)}</div>`;
  }
  const space = q.answer_space;
  const lines = Math.max(1, space.lines || (q.matching ? q.matching.left.length : 1));
  const written = mark?.text ? handwriting(mark.text) : "";
  // `blank` with 0-1 lines is a fill-in: the short write-on line. 2 or more lines is unruled working space.
  const fillIn = space.kind === "blank" && (space.lines || 0) <= 1;
  const unruled = space.kind === "blank" && !fillIn;
  if (q.parts && q.parts.length > 0 && ["box", "lines", "full_page", "blank"].includes(space.kind)) {
    const n = q.parts.length;
    const kind = space.kind === "lines" ? "lines" : space.kind === "blank" ? "blank" : "box";
    const rowLines = Math.ceil(Math.max(1, lines) / n);
    // at least two line-heights, so the label never clips with many parts and few lines
    const rowHeight = Math.max(2 * LINE_HEIGHT, space.kind === "full_page" ? 640 / n : space.kind === "box" ? (Math.max(3, lines) * LINE_HEIGHT) / n : rowLines * LINE_HEIGHT);
    const rowStyle = unruled ? ";border-top:none" : fillIn ? ";width:60%;border-bottom:1px solid #333" : "";
    const rows = q.parts
      .map(
        (p, i) =>
          `<div ${partRowAttr(p.label)} style="height:${rowHeight}px${rowStyle}"><span class="part-label">${escapeHtml(p.label)}</span>${
            kind === "lines" ? '<div class="rule-line"></div>'.repeat(rowLines) : ""
          }${i === 0 ? written : ""}${mark?.parts?.[p.label] ? handwriting(mark.parts[p.label]) : ""}</div>`,
      )
      .join("");
    const areaStyle = kind === "blank" ? ' style="height:auto;width:auto;border-bottom:none"' : "";
    return `${lists}<div ${attrs.replace("__KIND__", kind)}${areaStyle}>${rows}</div>`;
  }
  switch (space.kind) {
    case "blank":
      return fillIn
        ? `${lists}<div ${attrs.replace("__KIND__", "blank")}>${written}</div>`
        : `${lists}<div ${attrs.replace("__KIND__", "blank")} style="height:${lines * LINE_HEIGHT}px;width:auto;border-bottom:none">${written}</div>`;
    case "box":
      return `${lists}<div ${attrs.replace("__KIND__", "box")} style="height:${Math.max(3, lines) * LINE_HEIGHT}px">${written}</div>`;
    case "full_page":
      return `${lists}<div ${attrs.replace("__KIND__", "box")} style="height:640px">${written}</div>`;
    default:
      return `${lists}<div ${attrs.replace("__KIND__", "lines")}>${'<div class="rule-line"></div>'.repeat(lines)}${written}</div>`;
  }
}

/** Style extraction sometimes copies the test's general instructions into a section; printing them twice looks wrong. */
function repeatsGeneral(text: string, exam: Exam): boolean {
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(text) !== "" && norm(text) === norm(exam.general_instructions);
}

function blockHtml(block: ExamBlock, index: number, exam: Exam, layout: Layout, marks: Marks): string {
  if (block.kind === "section") {
    const section = exam.sections.find((s) => s.id === block.section_id);
    const each = layout.points_placement === "section_header" ? uniformPoints(exam, block.section_id) : null;
    return `<section class="block section-head" data-block="${index}">${section?.title ? `<h2>${escapeHtml(section.title)}</h2>` : ""}${
      section?.instructions && !repeatsGeneral(section.instructions, exam) ? `<div class="instructions">${renderMarkdown(section.instructions, true)}</div>` : ""
    }${each !== null ? `<div class="pts-note">(${each} point${each === 1 ? "" : "s"} each)</div>` : ""}</section>`;
  }
  const q = exam.questions.find((o) => o.number === block.question)!;
  const placement = layout.points_placement === "section_header" && uniformPoints(exam, q.section_id) === null ? "after_stem" : layout.points_placement;
  const pts = `<span class="pts">${questionPoints(q, layout)}</span>`;
  let stem = renderMarkdown(q.prompt_md).trim();
  // Points sit inside the stem's first or last paragraph, not on a line of their own.
  if (placement === "before_stem") stem = /^<p>/.test(stem) ? stem.replace(/^<p>/, `<p>${pts}`) : pts + stem;
  if (placement === "after_stem") stem = /<\/p>$/.test(stem) ? stem.replace(/<\/p>$/, `${pts}</p>`) : stem + pts;
  const parts = (q.parts ?? [])
    .map(
      (p) =>
        `<div class="part"><b>${escapeHtml(p.label)}</b> ${renderMarkdown(p.prompt_md, true)}${
          layout.part_points === "with_parts" ? ` <span class="pts">[${p.points} point${p.points === 1 ? "" : "s"}]</span>` : ""
        }</div>`,
    )
    .join("");
  return `<div class="block question" data-block="${index}" data-q="${q.number}"><div class="q-row"><span class="q-num">${escapeHtml(questionLabel(q, exam, layout))}</span><div class="q-body">${
    placement === "margin" ? `<span class="pts-margin">${pts}</span>` : ""
  }<div class="stem">${stem}</div>${parts}${answerArea(q, marks[q.number])}</div></div></div>`;
}

function headerHtml(exam: Exam): string {
  return `<header class="exam-header"><h1>${escapeHtml(exam.title)}</h1>${
    exam.general_knowledge ? `<div class="gk">General knowledge, not your materials: these questions were written from a topic list.</div>` : ""
  }<div class="meta">Time: ${exam.time_limit_minutes} minutes · Total: ${exam.total_points} point${exam.total_points === 1 ? "" : "s"}</div><div class="name-line">Name <span class="rule"></span> Date <span class="rule short"></span></div>${
    exam.general_instructions.trim() ? `<div class="general-instructions">${renderMarkdown(exam.general_instructions)}</div>` : ""
  }</header>`;
}

export function styles(paper: PaperSize): string {
  const { width, height } = PAGE_SIZE[paper];
  const inner = width - 2 * PAGE_MARGIN;
  return `
@page { size: ${width}px ${height}px; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: "Times New Roman", Times, serif; font-size: 15px; line-height: 1.4; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.measure { width: ${inner}px; }
.page { width: ${width}px; height: ${height}px; position: relative; overflow: hidden; break-after: page; }
.page:last-child { break-after: auto; }
.page-body { position: absolute; top: ${PAGE_MARGIN}px; left: ${PAGE_MARGIN}px; width: ${inner}px; height: ${bodyHeight(paper)}px; overflow: hidden; }
.page-footer { position: absolute; left: ${PAGE_MARGIN}px; top: ${PAGE_MARGIN + bodyHeight(paper)}px; width: ${inner}px; height: ${FOOTER_HEIGHT}px; display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: #333; }
.qr svg { width: 72px; height: 72px; display: block; }
.exam-header { display: flow-root; padding-bottom: 18px; }
.exam-header h1 { font-size: 20px; margin: 0 0 6px; }
.exam-header .gk { font-weight: bold; margin-bottom: 4px; }
.exam-header .meta { margin-bottom: 10px; }
.name-line { display: flex; align-items: flex-end; gap: 8px; }
.name-line .rule { flex: 3; border-bottom: 1px solid #000; height: 18px; }
.name-line .rule.short { flex: 1; }
.block { display: flow-root; padding-bottom: 14px; }
.section-head h2 { font-size: 17px; margin: 0 0 4px; }
.section-head .instructions { font-style: italic; }
.q-row { display: flex; gap: 8px; }
.q-num { font-weight: bold; min-width: 30px; }
.q-body { flex: 1; min-width: 0; position: relative; }
.stem p { margin: 0 0 6px; }
.stem .pts { margin: 0 4px; white-space: nowrap; }
.part { margin: 0 0 4px 12px; }
.part .pts { margin-left: 4px; white-space: nowrap; }
.general-instructions { margin-top: 12px; font-style: italic; }
.general-instructions p { margin: 0 0 4px; }
.part-row { position: relative; box-sizing: border-box; }
.part-row + .part-row { border-top: 1px dashed #888; }
.part-label { position: absolute; top: 2px; left: 4px; font-weight: bold; font-size: 13px; }
.part-row .rule-line:first-of-type { padding-left: 36px; }
.pts-margin { position: absolute; right: 0; top: 0; }
.answer-area { position: relative; min-height: 24px; }
.answer-area.options .option { display: flex; gap: 8px; padding: 2px 0; }
.opt-label { position: relative; display: inline-block; min-width: 22px; }
.mark-circle, .mark-crossed { position: absolute; left: -10px; top: -5px; width: 38px; height: 31px; overflow: visible; }
.matching { display: flex; gap: 40px; margin: 4px 0 6px; }
.answer-area.lines { margin-top: 6px; }
.rule-line { height: ${LINE_HEIGHT}px; box-sizing: border-box; border-bottom: 1px solid #888; }
.answer-area.lines .handwriting { position: absolute; top: 0; left: 0; }
.answer-area.box { margin-top: 6px; border: 1px solid #333; box-sizing: border-box; }
.answer-area.blank { margin-top: 6px; height: 36px; width: 60%; border-bottom: 1px solid #333; }
.handwriting { font-family: "Bradley Hand", "Noteworthy", "Marker Felt", "Comic Sans MS", cursive; font-size: 20px; line-height: ${LINE_HEIGHT}px; color: #1b2f8a; padding-left: 8px; white-space: pre-line; }
.part-row .handwriting { padding-left: 40px; }
.answer-area.options .handwriting { padding-left: 30px; }
`;
}

/**
 * The student's exam as HTML. Without `pages`, one column of measurable blocks; with `pages`, fixed-size pages
 * with a QR code and "Page n of N" footer. Takes no answer key, so it cannot print one.
 */
export function examHtml(exam: Exam, layout: Layout, opts: ExamHtmlOptions): string {
  const blocks = examBlocks(exam);
  const marks = opts.marks ?? {};
  const font = opts.handwritingFont ? `\n.handwriting { font-family: "${opts.handwritingFont.replace(/["\\<>;{}]/g, "")}", cursive; }` : "";
  const render = (index: number) => blockHtml(blocks[index]!, index, exam, layout, marks);
  let body: string;
  if (!opts.pages) {
    body = `<div class="measure">${headerHtml(exam)}${blocks.map((_, i) => render(i)).join("")}</div>`;
  } else {
    const count = opts.pages.length;
    body = opts.pages
      .map(
        (indices, p) =>
          `<div class="page" data-page="${p + 1}"><div class="page-body">${p === 0 ? headerHtml(exam) : ""}${indices.map(render).join("")}</div><div class="page-footer"><span class="exam-id">${escapeHtml(exam.id)}</span><span class="page-no">Page ${p + 1} of ${count}</span><div class="qr">${opts.qr?.[p] ?? ""}</div></div></div>`,
      )
      .join("");
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' file:; font-src file: data:; img-src data:"><title>${escapeHtml(exam.title)}</title><link rel="stylesheet" href="${katexCss}"><style>${styles(layout.paper_size)}${font}</style></head><body>${body}</body></html>`;
}
