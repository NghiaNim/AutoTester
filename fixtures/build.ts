/**
 * Builds the binary fixtures from the sources in fixtures/src.
 *   npx tsx fixtures/build.ts
 * Needs pdflatex on PATH for the LaTeX samples. The outputs are committed, so a new machine
 * does not need to run this.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import { PDFDocument, PDFFont, StandardFonts, rgb } from "pdf-lib";
import PptxGenJSImport from "pptxgenjs";
import sharp from "sharp";
import { printPdf, screenshotPages } from "../lib/render/chrome";
import { countWords } from "../evals/lib/exam-text";
import { BUNDLES, Bundle, WebSection } from "./src/materials";
import { CODE_COURSE, CODE_EXAMS, CODE_INSTRUCTIONS, CODE_MINUTES, CODE_TOTAL_POINTS, CodeExam } from "./src/code-reading";
import { ESSAY_COURSE, ESSAY_EXAMS, ESSAY_INSTRUCTIONS, ESSAY_MINUTES, ESSAY_TOTAL_POINTS, EssayExam } from "./src/essay-exam";
import { FILL_COURSE, FILL_INSTRUCTIONS, FILL_MINUTES, FILL_QUIZZES, FILL_TOTAL_POINTS, FillQuiz } from "./src/fill-in-quiz";
import { MC_COURSE, MC_INSTRUCTIONS, MC_NAME_LINE, MC_QUIZZES, McQuiz } from "./src/mc-quiz";
import {
  TOPICAL_COURSE,
  TOPICAL_EXAMS,
  TOPICAL_INSTRUCTIONS,
  TOPICAL_MC_POINTS,
  TOPICAL_MINUTES,
  TOPICAL_PART_POINTS,
  TOPICAL_SECTION_POINTS,
  TOPICAL_TOTAL_POINTS,
  TopicalExam,
} from "./src/topical-final";
import { WORKED_COURSE, WORKED_EXAMS, WORKED_INSTRUCTIONS, WorkedExam } from "./src/worked-midterm";

const PptxGenJS = ((PptxGenJSImport as unknown as { default?: typeof PptxGenJSImport }).default ?? PptxGenJSImport) as typeof PptxGenJSImport;

const ROOT = path.resolve(import.meta.dirname, "..");
const packDir = (pack: string, ...rest: string[]) => path.join(ROOT, "fixtures", "packs", pack, ...rest);

function write(file: string, data: string | Uint8Array) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

const stats: Record<string, { pages: number; words: number }> = {};

/* ---------- mc-quiz samples: DOCX ---------- */

const LABELS = ["A", "B", "C", "D"];
const MC_PAGE_BREAK_BEFORE = new Set([8, 15]);

async function buildQuiz(quiz: McQuiz) {
  const children: Paragraph[] = [
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: MC_COURSE, bold: true, size: 28 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [new TextRun({ text: quiz.title, bold: true, size: 26 })] }),
    new Paragraph({ spacing: { after: 160 }, children: [new TextRun(MC_NAME_LINE)] }),
    new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: MC_INSTRUCTIONS, italics: true })] }),
  ];
  quiz.questions.forEach((question, i) => {
    const number = i + 1;
    children.push(
      new Paragraph({
        keepNext: true,
        pageBreakBefore: MC_PAGE_BREAK_BEFORE.has(number),
        spacing: { before: 200, after: 60 },
        children: [new TextRun(`${number}. ${question.stem}`)],
      }),
    );
    question.options.forEach((option, j) => {
      children.push(
        new Paragraph({
          keepNext: j < question.options.length - 1,
          indent: { left: 540 },
          children: [new TextRun(`${LABELS[j]}. ${option}`)],
        }),
      );
    });
  });
  const doc = new Document({
    creator: "BIOL 101 staff",
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [
      {
        properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
        children,
      },
    ],
  });
  write(packDir("mc-quiz", "samples", quiz.file), await Packer.toBuffer(doc));
  const text = [MC_INSTRUCTIONS, ...quiz.questions.flatMap((q) => [q.stem, ...q.options])].join(" ");
  stats[`mc-quiz/${quiz.file}`] = { pages: MC_PAGE_BREAK_BEFORE.size + 1, words: countWords(text) };
}

/* ---------- worked-midterm samples: LaTeX ---------- */

const PART_SPACE: Record<number, string> = { 3: "0.9in", 4: "1.4in", 5: "1.8in", 6: "2.2in" };

function texFor(exam: WorkedExam): string {
  const problems = exam.problems
    .map((problem, i) => {
      const parts = problem.parts
        .map((part, j) => `\\item[(${"abc"[j]})] [${part.points} points] ${part.text}\n\\vspace{${PART_SPACE[part.points] ?? "1.5in"}}`)
        .join("\n");
      return `\\noindent\\textbf{Problem ${i + 1}.} [${problem.points} points] ${problem.stem}\n\\begin{itemize}\n${parts}\n\\end{itemize}`;
    })
    .join("\n\n");
  return `\\documentclass[11pt]{article}
\\usepackage[letterpaper,margin=1in]{geometry}
\\usepackage{amsmath,amssymb}
\\pagestyle{plain}
\\begin{document}
\\noindent\\textbf{${WORKED_COURSE}}\\hfill\\textbf{${exam.exam}, ${exam.term}}\\\\[2pt]
\\noindent Name: \\rule{2.5in}{0.4pt}\\hfill Time: 50 minutes\\\\[6pt]
\\noindent\\textit{Instructions.} ${WORKED_INSTRUCTIONS}

\\bigskip

${problems}
\\end{document}
`;
}

function pdflatex(tex: string, outFile: string): number {
  const dir = mkdtempSync(path.join(tmpdir(), "fixture-tex-"));
  writeFileSync(path.join(dir, "doc.tex"), tex);
  const log = execFileSync("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", "doc.tex"], { cwd: dir, encoding: "utf8" });
  write(outFile, readFileSync(path.join(dir, "doc.pdf")));
  const pages = /Output written on doc\.pdf \((\d+) pages?/.exec(log);
  if (!pages) throw new Error(`could not read the page count for ${outFile}`);
  return Number(pages[1]);
}

function buildMidterm(exam: WorkedExam) {
  const pages = pdflatex(texFor(exam), packDir("worked-midterm", "samples", exam.file));
  const text = [WORKED_INSTRUCTIONS, ...exam.problems.flatMap((p) => [p.stem, ...p.parts.map((part) => part.text)])].join(" ");
  stats[`worked-midterm/${exam.file}`] = { pages, words: countWords(text) };
}

/* ---------- topical-final samples: LaTeX, built only when asked (--samples-tex) ---------- */

const texEscape = (text: string) => text.replace(/([$%&#_{}])/g, "\\$1");

function topicalTexFor(exam: TopicalExam): string {
  let number = 0;
  const sections = exam.sections
    .map((section, i) => {
      number = 0;
      const mc = section.mc
        .map((q, j) => {
          number += 1;
          const options = q.options.map((option, k) => `\\item[${LABELS[k]}.] ${texEscape(option)}`).join("\n");
          return `\\noindent\\textbf{${number}.} \\textit{(${TOPICAL_MC_POINTS[j]} point${TOPICAL_MC_POINTS[j] === 1 ? "" : "s"})} ${texEscape(q.stem)}\n\\begin{list}{}{\\setlength{\\leftmargin}{0.5in}\\setlength{\\itemsep}{0pt}\\setlength{\\topsep}{2pt}\\setlength{\\labelwidth}{0.3in}}\n${options}\n\\end{list}\n\\vspace{6pt}`;
        })
        .join("\n\n");
      number += 1;
      const boxes = section.short.parts
        .map(
          (text, j) =>
            `\\noindent\\textbf{(${"ab"[j]})} \\textit{${TOPICAL_PART_POINTS[j]} points} ${texEscape(text)}\\\\[4pt]\n\\fbox{\\begin{minipage}[t][1.3in]{0.97\\textwidth}\\vspace{0.3in}\\rule{\\linewidth}{0.4pt}\\par\\vspace{0.3in}\\rule{\\linewidth}{0.4pt}\\par\\vspace{0.3in}\\rule{\\linewidth}{0.4pt}\\end{minipage}}\\\\[8pt]`,
        )
        .join("\n");
      const head = `\\section*{Part ${i + 1}: ${texEscape(section.topic)} (${TOPICAL_SECTION_POINTS} points)}`;
      return `${i > 0 ? "\\clearpage\n" : ""}${head}\n\n${mc}\n\n\\begin{minipage}{\\textwidth}\n\\noindent\\textbf{${number}.} ${texEscape(section.short.stem)}\\\\[4pt]\n${boxes}\n\\end{minipage}`;
    })
    .join("\n\n");
  return `\\documentclass[11pt]{article}
\\usepackage[letterpaper,margin=1in]{geometry}
\\pagestyle{plain}
\\setlength{\\parindent}{0pt}
\\begin{document}
\\begin{center}
{\\Large\\textbf{${TOPICAL_COURSE}}}\\\\[4pt]
{\\large\\textbf{${exam.exam}, ${exam.term}}}
\\end{center}
\\noindent Name: \\rule{2.6in}{0.4pt}\\hfill Student ID: \\rule{1.6in}{0.4pt}\\\\[6pt]
\\noindent Duration: ${TOPICAL_MINUTES} minutes\\hfill Total: ${TOPICAL_TOTAL_POINTS} points

\\medskip
\\noindent\\textit{Instructions.} ${texEscape(TOPICAL_INSTRUCTIONS)}

\\bigskip

${sections}
\\end{document}
`;
}

function buildTopicalSamples() {
  for (const exam of TOPICAL_EXAMS) {
    const tex = topicalTexFor(exam);
    write(path.join(ROOT, "fixtures", "src", "topical-final", exam.file.replace(/\.pdf$/, ".tex")), tex);
    const pages = pdflatex(tex, packDir("topical-final", "samples", exam.file));
    const text = [
      TOPICAL_INSTRUCTIONS,
      ...exam.sections.flatMap((s) => [s.topic, ...s.mc.flatMap((q) => [q.stem, ...q.options]), s.short.stem, ...s.short.parts]),
    ].join(" ");
    stats[`topical-final/${exam.file}`] = { pages, words: countWords(text) };
  }
}

/* ---------- fill-in-quiz samples: HTML printed to PDF by Chrome, built only when asked (--samples-html) ---------- */

/** The right-hand definitions are printed in a fixed shuffled order so the answer is not the row's own letter. */
const FILL_SHUFFLE = [3, 0, 5, 1, 4, 2];

function fillQuizHtml(quiz: FillQuiz): string {
  const e = escapeXml;
  const lettered = FILL_SHUFFLE.map((i) => quiz.matching[i]!.definition);
  const matching = quiz.matching
    .map((pair, i) => `<tr><td class="t">${e(pair.term)}</td><td class="line">______</td><td class="n">${LABELS_AF[i]}.</td><td>${e(lettered[i]!)}</td></tr>`)
    .join("\n");
  const fill = quiz.fillIn.map((q, i) => `<li value="${i + 2}">${e(q)}</li>`).join("\n");
  const tf = quiz.trueFalse.map((q, i) => `<li value="${i + 10}"><span class="tf">True &nbsp; False</span>${e(q)}</li>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(quiz.title)}</title><style>
@page{size:letter;margin:0.55in 0.7in}
body{font-family:"Helvetica Neue",Arial,sans-serif;font-size:10.5pt;line-height:1.3;color:#111}
h1{font-size:15pt;margin:0}.sub{margin:2px 0 8px;font-size:11pt}.meta{display:flex;justify-content:space-between;margin:4px 0}
h2{font-size:11.5pt;margin:12px 0 4px;border-bottom:1px solid #444}p.i{margin:6px 0}
table{border-collapse:collapse;width:100%}td{padding:2px 6px 2px 0;vertical-align:top}td.t{width:150px;padding-left:26px}td.n{width:20px}td.line{width:60px}
ol{margin:0;padding-left:0;list-style:none}li{margin:3px 0;padding-left:26px;position:relative}li::before{content:attr(value) ".";position:absolute;left:0}
.tf{display:inline-block;width:92px;font-weight:bold}
</style></head><body>
<h1>${e(FILL_COURSE)}</h1><div class="sub">${e(quiz.title)}, ${e(quiz.term)}</div>
<div class="meta"><span>Name: ______________________________</span><span>Time: ${FILL_MINUTES} minutes &nbsp;·&nbsp; Total: ${FILL_TOTAL_POINTS} points</span></div>
<p class="i"><i>Instructions.</i> ${e(FILL_INSTRUCTIONS)}</p>
<h2>Part A: Matching (6 points)</h2>
<p class="i">1. Match each term to its definition. Each definition is used once. (1 point each pair)</p>
<table>${matching}</table>
<h2>Part B: Fill in the blank (8 points, 1 point each)</h2>
<ol>${fill}</ol>
<h2>Part C: True or false (6 points, 1 point each)</h2>
<ol>${tf}</ol>
</body></html>`;
}

const LABELS_AF = ["A", "B", "C", "D", "E", "F"];

async function buildFillSamples() {
  for (const quiz of FILL_QUIZZES) {
    const pdf = await printPdf(fillQuizHtml(quiz));
    write(packDir("fill-in-quiz", "samples", quiz.file), pdf);
    const doc = await PDFDocument.load(pdf);
    stats[`fill-in-quiz/${quiz.file}`] = { pages: doc.getPageCount(), words: countWords([FILL_INSTRUCTIONS, ...quiz.matching.flatMap((p) => [p.term, p.definition]), ...quiz.fillIn, ...quiz.trueFalse].join(" ")) };
  }
}

/* ---------- essay-exam samples: typeset, rasterized, noised, image-only PDF; built only when asked (--samples-scan) ---------- */

const ESSAY_PAGE_W = 816; // US letter at 96 CSS px per inch
const ESSAY_PAGE_H = 1056;

function essayExamHtml(exam: EssayExam): string {
  const e = escapeXml;
  const lines = (n: number) => `<div class="lines" style="height:${n * 32}px"></div>`;
  const question = (n: number, points: number, text: string) =>
    `<div class="q"><b>${n}.</b> <b>(${points} points)</b> ${e(text)}</div>`;
  // A cover page carries the header; every short essay then has the same 22 ruled lines, the long essay 22 and 27.
  const pages = [
    `<section class="page"><div class="head"><div class="course">${e(ESSAY_COURSE)}</div><div class="exam">${e(exam.title)}, ${e(exam.term)}</div>
<div class="meta"><span>Name: ______________________________</span><span>Time: ${ESSAY_MINUTES} minutes &nbsp;·&nbsp; Total: ${ESSAY_TOTAL_POINTS} points</span></div>
<p><i>Instructions.</i> ${e(ESSAY_INSTRUCTIONS)}</p></div></section>`,
    `<section class="page"><h2>Section A: Short essays (30 points)</h2><p class="sm">Answer both questions. Each is worth 15 points; write on the lines below it.</p>${question(1, 15, exam.short[0])}${lines(22)}</section>`,
    `<section class="page">${question(2, 15, exam.short[1])}${lines(22)}</section>`,
    `<section class="page"><h2>Section B: Long essay (30 points)</h2><p class="sm">Answer the question below. Plan before you write; you have two pages.</p>${question(3, 30, exam.long)}${lines(22)}</section>`,
    `<section class="page"><div class="cont">Question 3, continued</div>${lines(27)}</section>`,
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:"Times New Roman",Times,serif;font-size:15px;line-height:1.35;color:#151515}
.page{width:${ESSAY_PAGE_W}px;height:${ESSAY_PAGE_H}px;box-sizing:border-box;padding:64px 72px;background:#fff;display:flex;flex-direction:column;overflow:hidden}
.course{font-size:22px;font-weight:bold}.exam{font-size:17px;margin:2px 0 10px}.meta{display:flex;justify-content:space-between;margin:6px 0}
h2{font-size:16px;margin:14px 0 2px;border-bottom:1px solid #333;padding-bottom:2px}.sm{margin:4px 0 8px;font-size:13px}
.q{margin:12px 0 10px}.cont{font-style:italic;margin-bottom:6px;font-size:13px}
.lines{flex:none;margin-top:6px;background-image:repeating-linear-gradient(to bottom,transparent 0,transparent 31px,#555 31px,#555 32px)}
</style></head><body>${pages.join("")}</body></html>`;
}

/** A small deterministic generator, so a rebuild differs only by what Chrome and sharp themselves vary. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Light scan noise: slightly gray paper, a little grain, a rotation of at most 1 degree. */
async function scanned(png: Uint8Array, random: () => number): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const w = meta.width!;
  const h = meta.height!;
  const angle = (random() * 2 - 1) * 0.9;
  const rotated = await sharp(png)
    .linear(0.93, 6)
    .rotate(angle, { background: "#dcdcdc" })
    .resize(w, h, { fit: "cover" })
    .toBuffer();
  const grain = await sharp({ create: { width: w, height: h, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 14 } } }).png().toBuffer();
  return sharp(rotated).composite([{ input: grain, blend: "overlay" }]).greyscale().jpeg({ quality: 72 }).toBuffer();
}

async function buildEssaySamples() {
  for (const [i, exam] of ESSAY_EXAMS.entries()) {
    const shots = await screenshotPages(essayExamHtml(exam), SCAN_DPI);
    const random = seeded(240 + i);
    const pdf = await PDFDocument.create();
    pdf.setProducer("Scanner");
    pdf.setCreator("Scanner");
    for (const shot of shots) {
      const image = await pdf.embedJpg(await scanned(shot, random));
      const page = pdf.addPage([612, 792]);
      page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
    }
    write(packDir("essay-exam", "samples", exam.file), await pdf.save());
    stats[`essay-exam/${exam.file}`] = { pages: shots.length, words: countWords([ESSAY_INSTRUCTIONS, ...exam.short, exam.long].join(" ")) };
  }
}

/* ---------- code-reading samples: drawn straight into the PDF with Helvetica and Courier; built only when asked (--samples-pdflib) ---------- */

/** Two-page Python exams. No metadata is stamped, so a rebuild gives the same bytes. */
async function buildCodeSample(exam: CodeExam): Promise<{ bytes: Uint8Array; pages: number; words: number }> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const mono = await pdf.embedFont(StandardFonts.Courier);
  const W = 612;
  const H = 792;
  const LEFT = 44;
  const RIGHT = W - 44;
  const BOTTOM = 36;
  const ink = rgb(0.08, 0.08, 0.08);
  const drawn: string[] = [];
  let page = pdf.addPage([W, H]);
  let y = H - 40;

  const need = (height: number) => {
    if (y - height < BOTTOM) {
      page = pdf.addPage([W, H]);
      y = H - 40;
    }
  };
  const text = (raw: string, x: number, size: number, font: PDFFont = regular) => {
    const t = winAnsi(raw);
    drawn.push(t);
    page.drawText(t, { x, y, size, font, color: ink });
  };
  const paragraph = (raw: string, size: number, font: PDFFont = regular, width = RIGHT - LEFT) => {
    for (const line of wrapLines(raw, font, size, width)) {
      text(line, LEFT, size, font);
      y -= size + 3.5;
    }
  };
  const heading = (title: string, note: string) => {
    need(50);
    y -= 3;
    text(title, LEFT, 12, bold);
    page.drawLine({ start: { x: LEFT, y: y - 3 }, end: { x: RIGHT, y: y - 3 }, thickness: 0.8, color: ink });
    y -= 16;
    paragraph(note, 9, italic);
  };
  /** The bold number and points, then the prompt wrapped to the page. */
  const stem = (n: number, points: number, prompt: string) => {
    const label = `${n}. (${points} points) `;
    const indent = bold.widthOfTextAtSize(label, 10);
    const lines = wrapLines(prompt, regular, 10, RIGHT - LEFT - indent);
    text(label, LEFT, 10, bold);
    lines.forEach((line, i) => {
      text(line, LEFT + indent, 10);
      if (i < lines.length - 1) y -= 12.5;
    });
    y -= 14;
    return lines.length;
  };
  const CODE = 8;
  const LH = 9.6;
  const codeBox = (lines: string[], width: number) => {
    const height = lines.length * LH + 10;
    page.drawRectangle({ x: LEFT + 6, y: y - height + 4, width, height, color: rgb(0.94, 0.94, 0.94), borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
    lines.forEach((line, i) => {
      const t = winAnsi(line);
      if (t.trim()) drawn.push(t);
      page.drawText(t, { x: LEFT + 11, y: y - 1 - CODE * 0.78 - 5 - i * LH, size: CODE, font: mono, color: ink });
    });
    return height;
  };

  // Header
  text(CODE_COURSE, LEFT, 15, bold);
  y -= 19;
  text(`${exam.title}, ${exam.term}`, LEFT, 11.5);
  y -= 17;
  text("Name: ______________________________", LEFT, 10);
  const right = winAnsi(`Time: ${CODE_MINUTES} minutes  |  Total: ${CODE_TOTAL_POINTS} points`);
  text(right, RIGHT - regular.widthOfTextAtSize(right, 10), 10);
  y -= 16;
  paragraph(`Instructions. ${CODE_INSTRUCTIONS}`, 9.5, italic);

  // Section 1: code reading, the answer box beside each snippet
  heading("Section 1: Code reading (18 points)", "Each question is worth 3 points. Write exactly what the program prints in the box beside it.");
  let n = 1;
  for (const q of exam.code) {
    const height = q.code.length * LH + 10;
    need(14 + Math.max(height, 44) + 8);
    stem(n++, 3, q.prompt);
    y += 3;
    const codeWidth = 300;
    codeBox(q.code, codeWidth);
    const boxHeight = Math.max(height, 44);
    page.drawRectangle({ x: LEFT + 6 + codeWidth + 14, y: y - boxHeight + 4, width: RIGHT - (LEFT + 6 + codeWidth + 14), height: boxHeight, borderColor: ink, borderWidth: 0.8 });
    const saved = y;
    y -= 13;
    text("Output:", LEFT + 6 + codeWidth + 20, 8.5, italic);
    y = saved;
    y -= boxHeight + 7;
  }

  // Section 2: multiple choice
  heading("Section 2: Multiple choice (12 points)", "Each question is worth 2 points. Circle the one best answer.");
  for (const q of exam.choice) {
    need(14 + 2 * 13 + 8);
    stem(n++, 2, q.stem);
    y += 3;
    const row = q.options.map((option, i) => winAnsi(`${"ABCD"[i]}. ${option}`));
    const oneRow = row.reduce((sum, o) => sum + regular.widthOfTextAtSize(o, 9.5), 0) + 3 * 30 < RIGHT - LEFT - 18;
    let x = LEFT + 18;
    row.forEach((option, i) => {
      if (!oneRow && i === 2) {
        y -= 13;
        x = LEFT + 18;
      }
      text(option, x, 9.5);
      x += oneRow ? regular.widthOfTextAtSize(option, 9.5) + 30 : 250;
    });
    y -= 17;
  }

  // Section 3: explain the bug
  heading("Section 3: Explain the bug (12 points)", "Each question is worth 6 points. Write your answer on the lines below the code.");
  for (const q of exam.bugs) {
    const lines = wrapLines(q.prompt, regular, 10, RIGHT - LEFT - bold.widthOfTextAtSize("14. (6 points) ", 10)).length;
    need(lines * 12.5 + 14 + q.code.length * LH + 10 + 8 + 3 * 13 + 8);
    stem(n++, 6, q.prompt);
    y += 3;
    y -= codeBox(q.code, 330) + 8;
    for (let i = 0; i < 3; i++) {
      page.drawLine({ start: { x: LEFT + 6, y: y - 4 }, end: { x: RIGHT, y: y - 4 }, thickness: 0.5, color: rgb(0.35, 0.35, 0.35) });
      y -= 13;
    }
    y -= 4;
  }

  return { bytes: await pdf.save(), pages: pdf.getPageCount(), words: countWords(drawn.join(" ")) };
}

async function buildCodeSamples() {
  for (const exam of CODE_EXAMS) {
    const { bytes, pages, words } = await buildCodeSample(exam);
    write(packDir("code-reading", "samples", exam.file), bytes);
    stats[`code-reading/${exam.file}`] = { pages, words };
  }
}

/* ---------- materials: PPTX, HTML snapshot, topic list ---------- */

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A picture of a table, so its facts exist only as pixels in the deck. */
async function tableImage(rows: [string, string][]): Promise<Buffer> {
  const rowHeight = 110;
  const width = 1500;
  const height = rows.length * rowHeight + 20;
  const body = rows
    .map(([left, right], i) => {
      const y = 10 + i * rowHeight;
      return `<rect x="10" y="${y}" width="${width - 20}" height="${rowHeight}" fill="${i % 2 ? "#f3f4f6" : "#ffffff"}" stroke="#374151" stroke-width="2"/>
<line x1="430" y1="${y}" x2="430" y2="${y + rowHeight}" stroke="#374151" stroke-width="2"/>
<text x="30" y="${y + 66}" font-family="Helvetica, Arial, sans-serif" font-size="34" font-weight="bold" fill="#111827">${escapeXml(left)}</text>
<text x="450" y="${y + 66}" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">${escapeXml(right)}</text>`;
    })
    .join("\n");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function buildDeck(bundle: Bundle) {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_4x3";
  pptx.author = "Course staff";
  const title = pptx.addSlide();
  title.addText(bundle.deckTitle, { x: 0.5, y: 2.4, w: 9, h: 1.2, fontSize: 40, bold: true, align: "center" });
  title.addText(bundle.deckSubtitle, { x: 0.5, y: 3.7, w: 9, h: 0.6, fontSize: 20, align: "center", color: "555555" });
  for (const slide of bundle.slides) {
    const s = pptx.addSlide();
    s.addText(slide.title, { x: 0.5, y: 0.35, w: 9, h: 0.9, fontSize: 30, bold: true });
    if ("bullets" in slide) {
      s.addText(
        slide.bullets.map((text) => ({ text, options: { bullet: true, breakLine: true } })),
        { x: 0.6, y: 1.5, w: 8.8, h: 5.2, fontSize: 20, valign: "top", paraSpaceAfter: 10 },
      );
    } else {
      const png = await tableImage(slide.imageRows);
      const meta = await sharp(png).metadata();
      const w = 9;
      s.addImage({ data: `image/png;base64,${png.toString("base64")}`, x: 0.5, y: 1.8, w, h: (w * meta.height!) / meta.width! });
    }
  }
  const buffer = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  write(packDir(bundle.pack, "materials", "deck.pptx"), buffer);
}

/* ---------- materials: the same deck as PDFs (text layer, and a scan of it) ---------- */

const PDF_W = 720; // 10 x 7.5 in, the PPTX's 4:3 layout
const PDF_H = 540;
const SCAN_DPI = 150;

/** The built-in PDF fonts are WinAnsi only; spell the few math symbols the slides use. */
const winAnsi = (text: string) => text.replace(/\u2212/g, "-").replace(/\u03bc/g, "mu").replace(/\u03c3/g, "sigma");

function wrapLines(raw: string, font: PDFFont, size: number, width: number): string[] {
  const text = winAnsi(raw);
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`;
    if (line !== "" && font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return line === "" ? lines : [...lines, line];
}

/** deck.pdf: one page per slide, real text, and the image-only facts embedded as pictures as in the PPTX. */
async function buildDeckPdf(bundle: Bundle): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const black = rgb(0.07, 0.07, 0.07);
  const centered = (page: ReturnType<typeof pdf.addPage>, text: string, font: PDFFont, size: number, y: number, color = black) =>
    page.drawText(text, { x: (PDF_W - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color });

  const title = pdf.addPage([PDF_W, PDF_H]);
  centered(title, winAnsi(bundle.deckTitle), bold, 40, PDF_H / 2 + 30);
  centered(title, winAnsi(bundle.deckSubtitle), regular, 20, PDF_H / 2 - 20, rgb(0.33, 0.33, 0.33));

  for (const slide of bundle.slides) {
    const page = pdf.addPage([PDF_W, PDF_H]);
    page.drawText(winAnsi(slide.title), { x: 36, y: PDF_H - 62, size: 28, font: bold, color: black });
    if ("bullets" in slide) {
      let y = PDF_H - 120;
      for (const bullet of slide.bullets) {
        wrapLines(bullet, regular, 18, 640).forEach((line, i) => {
          if (i === 0) page.drawText("\u2022", { x: 44, y, size: 18, font: regular, color: black });
          page.drawText(line, { x: 66, y, size: 18, font: regular, color: black });
          y -= 24;
        });
        y -= 10;
      }
    } else {
      const image = await pdf.embedPng(await tableImage(slide.imageRows));
      const width = 648;
      const height = (width * image.height) / image.width;
      page.drawImage(image, { x: 36, y: PDF_H - 130 - height, width, height });
    }
  }
  return pdf.save();
}

const htmlEscape = escapeXml;

/** The deck as HTML pages of the same size, to be photographed into the scan. */
async function deckHtml(bundle: Bundle): Promise<string> {
  const pages = [
    `<section class="page"><h1 class="t">${htmlEscape(bundle.deckTitle)}</h1><p class="s">${htmlEscape(bundle.deckSubtitle)}</p></section>`,
  ];
  for (const slide of bundle.slides) {
    const body =
      "bullets" in slide
        ? `<ul>${slide.bullets.map((b) => `<li>${htmlEscape(b)}</li>`).join("")}</ul>`
        : `<img src="data:image/png;base64,${(await tableImage(slide.imageRows)).toString("base64")}">`;
    pages.push(`<section class="page"><h2>${htmlEscape(slide.title)}</h2>${body}</section>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:Helvetica,Arial,sans-serif;color:#111}
.page{width:960px;height:720px;box-sizing:border-box;padding:48px;position:relative;background:#fff;overflow:hidden}
h2{font-size:38px;margin:0 0 36px}ul{font-size:25px;line-height:1.35;padding-left:34px;margin:0}li{margin-bottom:14px}
img{width:864px;display:block;margin-top:50px}.t{font-size:54px;text-align:center;margin:250px 0 16px}.s{font-size:27px;text-align:center;color:#555;margin:0}
</style></head><body>${pages.join("")}</body></html>`;
}

/** deck-scanned.pdf: every page a picture at about 150 dpi, no text layer, as a phone scan of the deck would be. */
async function buildScannedPdf(bundle: Bundle): Promise<Uint8Array> {
  const shots = await screenshotPages(await deckHtml(bundle), SCAN_DPI);
  const pdf = await PDFDocument.create();
  for (const shot of shots) {
    const image = await pdf.embedPng(shot);
    const page = pdf.addPage([PDF_W, PDF_H]);
    page.drawImage(image, { x: 0, y: 0, width: PDF_W, height: PDF_H });
  }
  return pdf.save();
}

async function buildDeckPdfs(bundle: Bundle) {
  write(packDir(bundle.pack, "materials", "deck.pdf"), await buildDeckPdf(bundle));
  write(packDir(bundle.pack, "materials", "deck-scanned.pdf"), await buildScannedPdf(bundle));
}

function sectionHtml(section: WebSection): string {
  const parts = [`<h2>${escapeXml(section.heading)}</h2>`, ...section.paragraphs.map((p) => `<p>${escapeXml(p)}</p>`)];
  if (section.list) parts.push(`<ul>\n${section.list.map((item) => `  <li>${escapeXml(item)}</li>`).join("\n")}\n</ul>`);
  if (section.table) {
    parts.push(
      `<table>\n${section.table.map(([a, b]) => `  <tr><th scope="row">${escapeXml(a)}</th><td>${escapeXml(b)}</td></tr>`).join("\n")}\n</table>`,
    );
  }
  return parts.join("\n");
}

/** A saved page with the clutter real pages have: navigation, a consent banner, a sidebar, scripts and a footer. */
function buildWeb(bundle: Bundle) {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeXml(bundle.webTitle)} | Open Course Notes</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:Georgia,serif;max-width:46rem;margin:2rem auto;line-height:1.6}nav a{margin-right:1rem}aside{border:1px solid #ccc;padding:1rem}</style>
<script>window.dataLayer = window.dataLayer || []; function track(e){ dataLayer.push({event: e}); } track("pageview");</script>
</head>
<body>
<div id="cookie-banner" role="dialog">We use cookies to remember your reading position. <button>Accept all</button> <button>Manage choices</button></div>
<header>
<nav><a href="/">Home</a><a href="/courses">Courses</a><a href="/library">Library</a><a href="/login">Sign in</a></nav>
</header>
<main>
<article>
<h1>${escapeXml(bundle.webTitle)}</h1>
<p class="byline">Open Course Notes · 9 minute read</p>
<p>${escapeXml(bundle.webIntro)}</p>
${bundle.webSections.map(sectionHtml).join("\n")}
</article>
<aside>
<h3>Popular this week</h3>
<ul><li><a href="/notes/study-habits">Ten study habits that work</a></li><li><a href="/notes/exam-anxiety">Managing exam anxiety</a></li><li><a href="/notes/citation">How to cite a source</a></li></ul>
<p>Subscribe to the newsletter for weekly study tips.</p>
</aside>
</main>
<footer><p>© Open Course Notes. Terms of use · Privacy policy · Contact</p></footer>
<script>document.getElementById("cookie-banner").addEventListener("click", function(){ this.remove(); });</script>
</body>
</html>
`;
  write(packDir(bundle.pack, "materials", "web", "snapshot.html"), html);
  write(packDir(bundle.pack, "materials", "topic-list.txt"), bundle.topicList.join("\n") + "\n");
}

/* ---------- sources that must be refused ---------- */

async function buildBadSources() {
  const dir = path.join(ROOT, "fixtures", "bad-sources");
  pdflatex("\\documentclass{article}\\pagestyle{empty}\\begin{document}\\null\\end{document}\n", path.join(dir, "blank.pdf"));
  const emptyDoc = new Document({ sections: [{ children: [new Paragraph("")] }] });
  write(path.join(dir, "empty.docx"), await Packer.toBuffer(emptyDoc));
  write(path.join(dir, "corrupt.pptx"), Buffer.from("This is not a zip archive, whatever the file name says.\n"));
  const blank = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: "#ffffff" } }).png().toBuffer();
  write(path.join(dir, "blank-page.png"), blank);
}

async function main() {
  // Needs pdflatex, so it runs only on request; the committed PDFs and .tex sources are the fixtures.
  if (process.argv.includes("--samples-tex")) {
    buildTopicalSamples();
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  if (process.argv.includes("--samples-scan")) {
    await buildEssaySamples();
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  if (process.argv.includes("--samples-pdflib")) {
    await buildCodeSamples();
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  if (process.argv.includes("--samples-html")) {
    await buildFillSamples();
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  // Builds the materials of the listed packs only, leaving every other pack's bytes alone.
  const only = process.argv.indexOf("--only");
  if (only !== -1) {
    const wanted = new Set((process.argv[only + 1] ?? "").split(","));
    for (const bundle of BUNDLES.filter((b) => wanted.has(b.pack))) {
      await buildDeck(bundle);
      await buildDeckPdfs(bundle);
      buildWeb(bundle);
    }
    return;
  }
  // Rebuilding everything rewrites the DOCX/PPTX/LaTeX bytes (timestamps), so the PDF decks can be built alone.
  if (process.argv.includes("--pdf-decks")) {
    for (const bundle of BUNDLES) await buildDeckPdfs(bundle);
    return;
  }
  for (const quiz of MC_QUIZZES) await buildQuiz(quiz);
  for (const exam of WORKED_EXAMS) buildMidterm(exam);
  for (const bundle of BUNDLES) {
    await buildDeck(bundle);
    await buildDeckPdfs(bundle);
    buildWeb(bundle);
  }
  await buildBadSources();
  console.log(JSON.stringify(stats, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
