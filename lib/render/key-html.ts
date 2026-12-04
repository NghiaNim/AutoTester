import type { AnswerKey, AnswerKeyEntry, Exam, ExamQuestion, MaterialSet, StyleProfile } from "@/lib/schemas";
import { escapeHtml, katexCss, questionLabel, renderMarkdown, styles } from "./exam-html";

type Layout = StyleProfile["layout"];
type Chunks = MaterialSet["chunks"];

const plural = (n: number) => `${n} point${n === 1 ? "" : "s"}`;

/** Where a question's source chunks came from, each source once, in first-seen order; topic-list chunks print nothing. */
function sourceLines(q: ExamQuestion, chunks: Chunks | null): string[] {
  if (!chunks) return [];
  const lines: string[] = [];
  for (const id of q.source_chunk_ids) {
    const source = chunks.find((c) => c.id === id)?.source;
    if (!source || source.kind === "topic_list") continue;
    const line = source.kind === "url" ? source.url : source.slide !== null ? `${source.file}, slide ${source.slide}` : source.page !== null ? `${source.file}, p. ${source.page}` : source.file;
    if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

export function answerLine(q: ExamQuestion, entry: AnswerKeyEntry): string {
  const a = entry.answer;
  switch (a.kind) {
    case "option": {
      const text = q.options?.find((o) => o.label === a.label)?.text_md;
      return `Answer: <b>${escapeHtml(a.label)}</b>${text ? ` ${renderMarkdown(text, true)}` : ""}`;
    }
    case "numeric":
      return `Answer: <b>${a.value}</b>${a.unit ? ` ${escapeHtml(a.unit)}` : ""} (tolerance ±${a.tolerance})`;
    case "accepted":
      return `Accepted answers${a.case_sensitive ? " (case sensitive)" : ""}: ${a.answers.map((x) => `<b>${escapeHtml(x)}</b>`).join("; ")}`;
    case "matching":
      return `Answer: ${a.pairs.map((p) => `${escapeHtml(p.left)} → ${escapeHtml(p.right)}`).join("; ")}`;
    case "open":
      return "";
  }
}

function rubricHtml(entry: AnswerKeyEntry): string {
  const rubric = entry.rubric;
  if (!rubric) return "";
  if (rubric.kind === "steps") {
    return `<ul class="rubric">${rubric.steps
      .map((s) => `<li>${s.part ? `<b>${escapeHtml(s.part)}</b> ` : ""}${renderMarkdown(s.description, true)} — ${plural(s.points)}</li>`)
      .join("")}</ul>`;
  }
  return rubric.criteria
    .map(
      (c) =>
        `<div class="criterion"><b>${escapeHtml(c.name)}</b>${c.part ? ` ${escapeHtml(c.part)}` : ""} — ${plural(c.points)}<div>${renderMarkdown(c.description, true)}</div><ul>${c.levels
          .map((l) => `<li>${escapeHtml(l.name)} (${l.percentage}%): ${renderMarkdown(l.description, true)}</li>`)
          .join("")}</ul></div>`,
    )
    .join("");
}

/** The question as printed: its stem, its parts with their points, its options with the correct one marked, and its matching lists. */
function questionHtml(q: ExamQuestion, entry: AnswerKeyEntry): string {
  const correct = entry.answer.kind === "option" ? entry.answer.label : null;
  const parts = (q.parts ?? [])
    .map((p) => `<div class="part"><b>${escapeHtml(p.label)}</b> ${renderMarkdown(p.prompt_md, true)} <span class="pts">[${plural(p.points)}]</span></div>`)
    .join("");
  const option = (o: { label: string; text_md: string }) => `${escapeHtml(o.label)}. ${renderMarkdown(o.text_md, true)}`;
  const options = q.options
    ? `<ul class="key-options">${q.options.map((o) => (o.label === correct ? `<li class="correct"><b>${option(o)} ✓</b></li>` : `<li>${option(o)}</li>`)).join("")}</ul>`
    : "";
  const list = (items: { label: string; text_md: string }[]) => `<ul class="key-match-list">${items.map((o) => `<li>${option(o)}</li>`).join("")}</ul>`;
  const matching = q.matching ? `<div class="key-matching">${list(q.matching.left)}${list(q.matching.right)}</div>` : "";
  return `<div class="key-question"><div class="stem">${renderMarkdown(q.prompt_md)}</div>${parts}${options}${matching}</div>`;
}

function entryHtml(q: ExamQuestion, label: string, entry: AnswerKeyEntry, chunks: Chunks | null): string {
  const answer = answerLine(q, entry);
  const sources = sourceLines(q, chunks);
  const mistakes = entry.common_mistakes;
  return `<section class="key-entry"><h2>${escapeHtml(label)} <span class="pts">(${plural(q.points)})</span></h2>${questionHtml(q, entry)}${
    answer ? `<p class="key-answer">${answer}</p>` : ""
  }<div class="key-solution">${renderMarkdown(entry.reference_solution_md)}</div>${rubricHtml(entry)}${
    mistakes.length > 0 ? `<div class="mistakes"><b>Common mistakes</b><ul>${mistakes.map((m) => `<li>${renderMarkdown(m, true)}</li>`).join("")}</ul></div>` : ""
  }${sources.length > 0 ? `<div class="sources"><b>Sources</b>: ${sources.map(escapeHtml).join("; ")}</div>` : ""}</section>`;
}

function sectionHead(exam: Exam, sectionId: string): string {
  const title = exam.sections.find((s) => s.id === sectionId)?.title;
  return title ? `<h3 class="key-section">${escapeHtml(title)}</h3>` : "";
}

/** The answer key as one flowing HTML document, for the teacher only; the student exam never sees it. */
export function keyHtml(exam: Exam, key: AnswerKey, sources: Chunks | null, layout: Layout): string {
  const title = `${exam.title} — Answer key`;
  let section: string | null = null;
  const body = exam.questions
    .map((q) => {
      const head = q.section_id !== section ? sectionHead(exam, q.section_id) : "";
      section = q.section_id;
      const label = questionLabel(q, exam, layout);
      const entry = key.entries.find((e) => e.number === q.number);
      return head + (entry ? entryHtml(q, label, entry, sources) : `<section class="key-entry"><h2>${escapeHtml(label)} <span class="pts">(${plural(q.points)})</span></h2><p class="no-entry"><b>No key entry</b> for this question.</p></section>`);
    })
    .join("");
  const css = `${styles(layout.paper_size)}
@page { margin: 54px; }
.key-body h1 { font-size: 20px; margin: 0 0 12px; }
.key-entry { break-inside: avoid-page; margin-bottom: 14px; }
.key-section { font-size: 17px; margin: 14px 0 6px; }
.key-entry h2 { font-size: 16px; margin: 0 0 4px; }
.key-entry p { margin: 0 0 4px; }
.key-entry ul { margin: 2px 0 4px; padding-left: 20px; }
.key-question { margin: 0 0 6px; }
.key-entry ul.key-options, .key-entry ul.key-match-list { list-style: none; padding-left: 12px; }
.key-matching { display: flex; gap: 40px; }
.sources { font-size: 13px; color: #333; }
`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' file:; font-src file: data:; img-src data:"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="${katexCss}"><style>${css}</style></head><body><div class="key-body"><h1>${escapeHtml(title)}</h1>${body}</div></body></html>`;
}
