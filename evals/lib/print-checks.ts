import { PDFDocument } from "pdf-lib";
import type { Browser } from "puppeteer-core";
import { onPage } from "@/lib/render/chrome";
import { decodeQr } from "@/lib/render/qr";
import type { AnswerKey, PaperSize, RenderedExam } from "@/lib/schemas";

const SIZES_PT: Record<PaperSize, { width: number; height: number }> = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
};
const SIZE_TOLERANCE_PT = 1;

/** Every page must be Letter or A4 within one point, and the paper the exam's style asks for. */
export async function pageSizeProblems(pdf: Uint8Array, paper: PaperSize): Promise<string[]> {
  const doc = await PDFDocument.load(pdf);
  const want = SIZES_PT[paper];
  const near = (a: number, b: number) => Math.abs(a - b) <= SIZE_TOLERANCE_PT;
  const problems: string[] = [];
  doc.getPages().forEach((page, i) => {
    const { width, height } = page.getSize();
    const isStandard = Object.values(SIZES_PT).some((s) => near(width, s.width) && near(height, s.height));
    const label = `${width.toFixed(2)}x${height.toFixed(2)} pt`;
    if (!isStandard) problems.push(`page ${i + 1} is ${label}, neither Letter nor A4`);
    else if (!near(width, want.width) || !near(height, want.height)) problems.push(`page ${i + 1} is ${label}, expected ${paper}`);
  });
  return problems;
}

/** The PDF must have exactly the pages the layout manifest lists: the QR codes and the reader rely on that page map. */
export async function pageCountProblems(pdf: Uint8Array, manifestPages: number): Promise<string[]> {
  const count = (await PDFDocument.load(pdf)).getPageCount();
  if (count === manifestPages) return [];
  return [`the PDF has ${count} page${count === 1 ? "" : "s"}; the layout manifest says ${manifestPages}`];
}

/** Decodes every 150 dpi page image and compares it with the manifest's QR payload for that page. */
export async function qrProblems(pngs: Uint8Array[], exam: RenderedExam): Promise<string[]> {
  const pages = exam.layout_manifest.pages;
  const problems: string[] = [];
  if (pngs.length !== pages.length) problems.push(`${pngs.length} page images for ${pages.length} manifest pages`);
  for (const [i, png] of pngs.entries()) {
    const want = pages[i]?.qr_payload;
    const got = await decodeQr(png);
    if (got === null) problems.push(`page ${i + 1}: QR code does not decode`);
    else if (got !== want) problems.push(`page ${i + 1}: QR says ${got}, manifest says ${want}`);
  }
  return problems;
}

const MARKUP: [string, RegExp][] = [
  ["$$", /\$\$/],
  ["\\frac", /\\frac/],
  ["\\command{", /\\[A-Za-z]+\{/],
  ["\\(", /\\\(/],
  ["\\[", /\\\[/],
  ["**", /\*\*/],
  ["```", /```/],
  ["$...$", /\$[^$\n]*[\\^_{][^$\n]*\$/],
];

/** Snippets of Markdown or LaTeX that reached the printed text. Plain currency such as "$2.00 to $2.50" is not markup. */
export function leftoverMarkup(text: string): string[] {
  const found: string[] = [];
  for (const [name, pattern] of MARKUP) {
    const match = pattern.exec(text);
    if (!match) continue;
    const start = Math.max(0, match.index - 15);
    const snippet = text.slice(start, match.index + match[0].length + 15).replace(/\s+/g, " ").trim();
    found.push(`${name}: "${snippet}"`);
  }
  return found;
}

const PRINTED_TEXT = `(() => {
  document.querySelectorAll(".katex-mathml").forEach((el) => { el.style.display = "none"; });
  return document.body.innerText;
})()`;

/** The text a reader of the printed page sees: the page's innerText, without KaTeX's hidden MathML copy. */
export async function printedText(html: string, browser: Browser): Promise<string> {
  return onPage(html, browser, 1, (page) => page.evaluate(PRINTED_TEXT) as Promise<string>);
}

const LAYOUT = `(() => {
  const out = [];
  document.querySelectorAll(".page").forEach((pageEl, p) => {
    const body = pageEl.querySelector(".page-body");
    if (!body) return;
    const box = body.getBoundingClientRect();
    if (body.scrollHeight > body.clientHeight + 1) out.push({ page: p + 1, q: null, what: "page content runs past the page body" });
    let previous = null;
    pageEl.querySelectorAll("[data-block]").forEach((block) => {
      const r = block.getBoundingClientRect();
      const q = block.dataset.q ? Number(block.dataset.q) : null;
      if (block.scrollHeight > block.clientHeight + 1) out.push({ page: p + 1, q, what: "content is clipped inside its block" });
      if (r.bottom > box.bottom + 1 || r.top < box.top - 1) out.push({ page: p + 1, q, what: "block crosses the edge of the page body" });
      if (previous && r.top < previous.bottom - 1) out.push({ page: p + 1, q, what: "block overlaps the one above it" });
      previous = r;
    });
  });
  const pagesOf = new Map();
  document.querySelectorAll(".page [data-q]").forEach((el) => {
    const n = el.dataset.q;
    if (!n) return;
    const pages = pagesOf.get(n) ?? new Set();
    pages.add(Number(el.closest(".page").dataset.page));
    pagesOf.set(n, pages);
  });
  pagesOf.forEach((pages, n) => {
    if (pages.size > 1) out.push({ page: Math.min(...pages), q: Number(n), what: "question is split across pages " + [...pages].sort((a, b) => a - b).join(" and ") });
  });
  return out;
})()`;

/** Blocks whose content is clipped, whose box crosses the page body, or that overlap their neighbour; questions whose stem, options or parts sit on different pages. */
export async function layoutProblems(html: string, browser: Browser): Promise<string[]> {
  const found = await onPage(html, browser, 1, (page) => page.evaluate(LAYOUT) as Promise<{ page: number; q: number | null; what: string }[]>);
  return found.map((f) => `page ${f.page}${f.q === null ? "" : ` question ${f.q}`}: ${f.what}`);
}

const FORBIDDEN_PROPERTIES = new Set(["answer", "rubric", "reference_solution_md", "common_mistakes"]);
const LEAK_WORDS = 8;

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => words(s).join(" "))
    .filter((s) => s.split(" ").length >= LEAK_WORDS);
}

function forbiddenPaths(value: unknown, path: string, out: string[]): void {
  if (Array.isArray(value)) value.forEach((v, i) => forbiddenPaths(v, `${path}[${i}]`, out));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_PROPERTIES.has(k)) out.push(`${path}.${k}`);
      forbiddenPaths(v, `${path}.${k}`, out);
    }
  }
}

/** Answer-key content in what a student receives: copied sentences in the printed text, or key fields in the exam JSON. */
export function keyLeaks(exam: RenderedExam, key: AnswerKey, studentText: string): string[] {
  const leaks: string[] = [];
  // A key sentence that the question itself prints (a solution restating its stem) is not key content.
  // Only that question's own printed text excuses it: a hint in another question or the instructions is a leak.
  const ownTextOf = (number: number): string => {
    const q = exam.questions.find((o) => o.number === number);
    if (!q) return "  ";
    const printed = [q.prompt_md, ...(q.options ?? []).map((o) => o.text_md), ...[...(q.matching?.left ?? []), ...(q.matching?.right ?? [])].map((o) => o.text_md), ...(q.parts ?? []).map((part) => part.prompt_md)];
    return ` ${printed.map((t) => words(t).join(" ")).join(" | ")} `;
  };
  const haystack = ` ${words(studentText).join(" ")} `;
  for (const entry of key.entries) {
    const ownText = ownTextOf(entry.number);
    const sources: [string, string][] = [["reference solution", entry.reference_solution_md]];
    for (const mistake of entry.common_mistakes) sources.push(["common mistake", mistake]);
    const rubric = entry.rubric;
    if (rubric?.kind === "criteria") {
      for (const c of rubric.criteria) {
        sources.push(["rubric description", c.description]);
        for (const level of c.levels) sources.push(["rubric description", level.description]);
      }
    } else if (rubric?.kind === "steps") {
      for (const s of rubric.steps) sources.push(["rubric description", s.description]);
    }
    for (const [kind, text] of sources) {
      for (const sentence of sentencesOf(text)) {
        if (ownText.includes(` ${sentence} `)) continue;
        if (haystack.includes(` ${sentence} `)) leaks.push(`question ${entry.number}: ${kind} sentence in the student text: "${sentence}"`);
      }
    }
  }
  const paths: string[] = [];
  forbiddenPaths(exam, "exam", paths);
  leaks.push(...paths.map((p) => `key property in the exam JSON: ${p}`));
  return leaks;
}
