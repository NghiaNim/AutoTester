import type { InputFile } from "@/lib/pipeline/types";
import { screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml, pagesFromManifest } from "@/lib/render/exam-html";
import { qrSvg } from "@/lib/render/qr";
import { isObjectiveType } from "@/lib/schemas";
import type { AnswerKey, AnswerKeyEntry, ExamQuestion, RenderedExam, StyleProfile } from "@/lib/schemas";
import { Result, err, ok } from "@/lib/utils/result";

export type SimulatedResponse = { option?: string; text?: string } | null;

const firstSentence = (text: string) => (/^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()).trim();

function rightAnswer(q: ExamQuestion, entry: AnswerKeyEntry): SimulatedResponse {
  const a = entry.answer;
  switch (a.kind) {
    case "option":
      return { option: a.label };
    case "numeric":
      return { text: a.unit ? `${a.value} ${a.unit}` : String(a.value) };
    case "accepted":
      return { text: a.answers[0]! };
    case "matching":
      return { text: a.pairs.map((p) => `${p.left} – ${p.right}`).join("\n") };
    default:
      return { text: firstSentence(entry.reference_solution_md) || q.prompt_md };
  }
}

function wrongAnswer(q: ExamQuestion, entry: AnswerKeyEntry): SimulatedResponse {
  const a = entry.answer;
  switch (a.kind) {
    case "option": {
      const wrong = (q.options ?? []).find((o) => o.label !== a.label);
      return wrong ? { option: wrong.label } : null;
    }
    case "numeric":
      return { text: String(a.value + 100 * (a.tolerance + 1)) };
    case "accepted":
      return { text: "I do not know" };
    case "matching":
      return { text: a.pairs.map((p, i) => `${p.left} – ${a.pairs[(i + 1) % a.pairs.length]!.right}`).join("\n") };
    default:
      return { text: "I am not sure how to answer this." };
  }
}

/**
 * Known answers for a simulated sitting: questions numbered by a multiple of 7 are left blank, multiples of 5
 * are answered wrongly, the rest correctly. `expected_points` is what a correct grader awards on the objective questions.
 */
export function simulateResponses(exam: RenderedExam, key: AnswerKey): { responses: Record<number, SimulatedResponse>; expected_points: number } {
  const responses: Record<number, SimulatedResponse> = {};
  let expected_points = 0;
  for (const q of exam.questions) {
    const entry = key.entries.find((e) => e.number === q.number);
    if (!entry || q.number % 7 === 0) {
      responses[q.number] = null;
      continue;
    }
    if (q.number % 5 === 0) {
      responses[q.number] = wrongAnswer(q, entry);
      continue;
    }
    responses[q.number] = rightAnswer(q, entry);
    if (isObjectiveType(q.type)) expected_points += q.points;
  }
  return { responses, expected_points };
}

/** The printed pages with the simulated pen marks, as 150 dpi PNG uploads named `page-<n>.png`. */
export async function renderFilledPages(exam: RenderedExam, layout: StyleProfile["layout"], responses: Record<number, SimulatedResponse>): Promise<Result<InputFile[]>> {
  const marks = Object.fromEntries(Object.entries(responses).filter((entry): entry is [string, NonNullable<SimulatedResponse>] => entry[1] !== null));
  const manifest = exam.layout_manifest;
  const qr = await Promise.all(manifest.pages.map((p) => qrSvg(p.qr_payload)));
  const html = examHtml(exam, layout, { pages: pagesFromManifest(exam, manifest), qr, marks });
  const shots = await withChrome((browser) => screenshotPages(html, 150, browser));
  if (shots.error !== null) return shots;
  if (shots.data.length !== manifest.page_count) return err(`printed ${shots.data.length} pages, expected ${manifest.page_count}`, 500);
  return ok(shots.data.map((bytes, i) => ({ name: `page-${i + 1}.png`, mime: "image/png", bytes })));
}
