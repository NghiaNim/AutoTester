import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { PipelineDeps } from "@/lib/pipeline";
import { identifyPages, readSubmission } from "@/lib/pipeline/read-submission";
import type { InputFile } from "@/lib/pipeline/types";
import { loadPrompt } from "@/lib/prompts/load";
import type { ExamQuestion, PageReport, Reading, ReadingSet } from "@/lib/schemas";
import { mapLimit } from "@/lib/utils/concurrency";
import { unseenResponses } from "./submissions";
import type { LoadedSubmissions, SubmissionAttempt, SubmissionResponse, SubmissionVersion } from "./submissions";
import { atLeast, atMost, every, need } from "./types";
import type { EvalOutcome, Measure } from "./types";

/**
 * E8 Reading: how well the app's own reader (`readSubmission`, with its page identification `identifyPages`) reads
 * the filled-in submission images, scored against the manifest's gold.
 *
 * Responses on a page that was never uploaded (`unseenResponses`) are left out of every reading-accuracy measure;
 * for them E8 checks only that the missing page is reported (detection).
 */

export type Identified = { pageForUpload: (number | null)[]; report: PageReport };
export type VersionData = { identified: Map<string, Identified>; readings: Map<string, ReadingSet> };

const VERSIONS: SubmissionVersion[] = ["scan", "photo"];
const versionName = (version: SubmissionVersion) => (version === "scan" ? "scans" : "photos");
const ATTEMPT_CONCURRENCY = 2;
const JUDGE_CONCURRENCY = 4;

/* ---------- the images ---------- */

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };

/** The attempt's uploaded images of this version, in upload order, as the app receives them. */
export async function uploadFiles(submissions: LoadedSubmissions, attempt: SubmissionAttempt, version: SubmissionVersion): Promise<InputFile[]> {
  return Promise.all(
    attempt.version_files[version].map(async (file) => ({
      name: path.basename(file),
      mime: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      bytes: new Uint8Array(await readFile(path.join(submissions.root, file))),
    })),
  );
}

const examOf = (submissions: LoadedSubmissions, attempt: SubmissionAttempt) => {
  const entry = submissions.exams.get(attempt.exam_file);
  if (!entry) throw new Error(`${attempt.id}: exam ${attempt.exam_file} is not loaded`);
  return entry;
};

/** Page identification of every attempt's uploads (no model call), by attempt id. */
export async function identifyAttempts(submissions: LoadedSubmissions, version: SubmissionVersion): Promise<Map<string, Identified>> {
  const results = await mapLimit(submissions.manifest.attempts, ATTEMPT_CONCURRENCY, async (attempt) => {
    const identified = await identifyPages(examOf(submissions, attempt).exam, await uploadFiles(submissions, attempt, version));
    return [attempt.id, need(identified, `identifyPages (${version} ${attempt.id})`)] as const;
  });
  return new Map(results);
}

/**
 * What the app reads from every attempt's uploads of this version (`readSubmission`, the read model behind
 * `deps`), by attempt id. A failed read stops the run (`need`), as a gate that cannot run fails.
 */
export async function readAttempts(submissions: LoadedSubmissions, version: SubmissionVersion, deps: PipelineDeps): Promise<Map<string, ReadingSet>> {
  const results = await mapLimit(submissions.manifest.attempts, ATTEMPT_CONCURRENCY, async (attempt) => {
    const read = await readSubmission(examOf(submissions, attempt).exam, await uploadFiles(submissions, attempt, version), deps, examOf(submissions, attempt).layout);
    return [attempt.id, need(read, `readSubmission (${version} ${attempt.id})`)] as const;
  });
  return new Map(results);
}

/* ---------- page identification and detection ---------- */

export type PageIdRow = { attempt: string; version: SubmissionVersion; upload: number; ok: boolean; expected: string; got: string };

/**
 * One row per upload: is it placed as gold says? The first copy of an own page must be placed as that page, a later
 * copy must be left out as a duplicate (not reported foreign), and another exam's page must be reported foreign.
 */
export function pageIdRows(attempt: SubmissionAttempt, version: SubmissionVersion, identified: Identified): PageIdRow[] {
  const foreign = new Set(identified.report.foreign.map((f) => f.upload_index));
  const seen = new Set<number>();
  return attempt.uploads[version].map((upload, i) => {
    const placedAs = identified.pageForUpload[i] ?? null;
    const got = foreign.has(i) ? "foreign" : placedAs === null ? "a duplicate copy" : `page ${placedAs}`;
    let expected: string;
    if (upload.exam_file !== attempt.exam_file) expected = "foreign";
    else if (seen.has(upload.page)) expected = "a duplicate copy";
    else {
      seen.add(upload.page);
      expected = `page ${upload.page}`;
    }
    return { attempt: attempt.id, version, upload: i, ok: got === expected, expected, got };
  });
}

export type DetectionRow = { attempt: string; version: SubmissionVersion; ok: boolean; expected: string; got: string };

const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
const describePages = (p: { missing: number[]; duplicate: number[]; foreign: number[] }) =>
  `missing [${p.missing.join(", ")}], duplicate [${p.duplicate.join(", ")}], foreign uploads [${p.foreign.join(", ")}]`;

/** The reported missing pages, duplicate pages and foreign uploads must equal gold exactly. */
export function detectionRow(attempt: SubmissionAttempt, version: SubmissionVersion, report: PageReport): DetectionRow {
  const gold = { missing: sorted(attempt.gold_pages.missing), duplicate: sorted(attempt.gold_pages.duplicate), foreign: sorted(attempt.gold_pages.foreign_upload_indexes) };
  const got = { missing: sorted(report.missing), duplicate: sorted(report.duplicate), foreign: sorted(report.foreign.map((f) => f.upload_index)) };
  const ok = JSON.stringify(gold) === JSON.stringify(got);
  return { attempt: attempt.id, version, ok, expected: describePages(gold), got: describePages(got) };
}

/* ---------- one response's reading ---------- */

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Each part's text in a multi-part transcription: what follows the part's printed label (case aside, at the start or
 * after white space) up to the next label. A part whose label is absent, or written alone, is null (read as blank).
 * When no label appears at all, the whole transcription stands for every part.
 */
export function partTexts(transcription: string, labels: string[]): (string | null)[] {
  const found = labels.map((label) => {
    const match = new RegExp(`(^|\\s)${escapeRegex(label)}`, "i").exec(transcription);
    return match ? { start: match.index + match[1]!.length, end: match.index + match[0].length } : null;
  });
  if (found.every((f) => f === null)) {
    const whole = transcription.trim();
    return labels.map(() => whole || null);
  }
  const starts = found.flatMap((f) => (f ? [f.start] : [])).sort((a, b) => a - b);
  return found.map((f) => {
    if (!f) return null;
    const next = starts.find((s) => s > f.start) ?? transcription.length;
    // A colon, full stop or free-standing dash after the label is a separator; a minus sign on a number is not.
    const text = transcription.slice(f.end, next).replace(/^\s*(?:[:.]|[-–—](?=\s|$))?\s*/, "").trim();
    return text || null;
  });
}

export type ReadAnswer = { state: Reading["state"]; option: string | null; text: string | null };

/** What the reading of a question says for one response: its selected option, or its part's text, or blank or unreadable. */
export function readAnswer(reading: Reading, question: ExamQuestion, part: string | undefined): ReadAnswer {
  if (reading.state !== "answered") return { state: reading.state, option: null, text: null };
  if (part === undefined) return { state: "answered", option: reading.selected_option, text: reading.transcription?.trim() || null };
  const labels = (question.parts ?? []).map((p) => p.label);
  const index = labels.indexOf(part);
  const text = index < 0 ? null : partTexts(reading.transcription ?? "", labels)[index]!;
  return text === null ? { state: "blank", option: null, text: null } : { state: "answered", option: null, text };
}

export type ResponseRow = { attempt: string; version: SubmissionVersion; response: SubmissionResponse; read: ReadAnswer };

export const rowName = (row: Pick<ResponseRow, "attempt" | "version" | "response">) => `${row.version} ${row.attempt} q${row.response.number}${row.response.part ?? ""}`;

/** Every response some upload of this version shows, with what was read for it; `unseen` counts those left out. */
export function responseRows(submissions: LoadedSubmissions, version: SubmissionVersion, readings: Map<string, ReadingSet>): { rows: ResponseRow[]; unseen: number } {
  const rows: ResponseRow[] = [];
  let unseen = 0;
  for (const attempt of submissions.manifest.attempts) {
    const { exam } = examOf(submissions, attempt);
    const set = readings.get(attempt.id);
    if (!set) throw new Error(`no ${version} reading of ${attempt.id}`);
    const hidden = new Set(unseenResponses(attempt, exam, version));
    unseen += hidden.size;
    for (const response of attempt.responses) {
      if (hidden.has(response)) continue;
      const question = exam.questions.find((q) => q.number === response.number);
      const reading = set.readings.find((r) => r.number === response.number);
      if (!question || !reading) throw new Error(`${attempt.id}: no question or reading ${response.number}`);
      rows.push({ attempt: attempt.id, version, response, read: readAnswer(reading, question, response.part) });
    }
  }
  return { rows, unseen };
}

/* ---------- the measures ---------- */

const OPTION_BAR: Record<SubmissionVersion, number> = { scan: 99, photo: 97 };

export function pageIdMeasure(rows: PageIdRow[], version: SubmissionVersion): Measure {
  const name = `page ID (${versionName(version)}): uploads placed as the page they show (a later copy as a duplicate, another exam's page as foreign)`;
  const ok = rows.filter((r) => r.ok).length;
  return version === "scan" ? every(name, ok, rows.length) : atLeast(name, ok, rows.length, 98);
}

export function detectionMeasure(rows: DetectionRow[], unseen: number): Measure {
  return every(
    `detection: attempts (scans and photos) whose reported missing pages, duplicate pages and foreign uploads match gold exactly (the ${unseen} responses on missing pages are left out of reading accuracy; for them only the missing page is checked)`,
    rows.filter((r) => r.ok).length,
    rows.length,
  );
}

const isChanged = (row: ResponseRow) => row.response.kind === "option" && row.response.changed_from !== undefined;
const optionRight = (row: ResponseRow) => row.read.state === "answered" && row.read.option === row.response.option;

/** Circled options read as the option circled; changed answers are measured on their own. */
export function optionMeasure(rows: ResponseRow[], version: SubmissionVersion): Measure {
  const plain = rows.filter((r) => r.version === version && r.response.kind === "option" && !isChanged(r));
  return atLeast(`options (${versionName(version)}): circled options read as circled (changed answers are measured on their own)`, plain.filter(optionRight).length, plain.length, OPTION_BAR[version]);
}

/** A changed answer is right only when the final option is read, not the struck-through one. */
export function changedMeasure(rows: ResponseRow[]): Measure {
  const changed = rows.filter(isChanged);
  return atLeast("changed answers (scans and photos): the final option read, not the struck-through one", changed.filter(optionRight).length, changed.length, 90);
}

/** [no blank earns points: blanks never read as an answer, real answers read as blank (at most 1%)] */
export function blankMeasures(rows: ResponseRow[]): [Measure, Measure] {
  const blanks = rows.filter((r) => r.response.kind === "blank");
  const real = rows.filter((r) => r.response.kind !== "blank");
  return [
    every("no blank earns points: blank answers and blank parts (scans and photos) never read as an answer", blanks.filter((r) => r.read.state !== "answered").length, blanks.length),
    atMost("real answers (scans and photos) read as blank", real.filter((r) => r.read.state === "blank").length, real.length, 1),
  ];
}

/* ---------- transcription and its judge ---------- */

export const TranscriptionVerdictSchema = z.object({ same_meaning: z.boolean(), reason: z.string() });
export type TranscriptionVerdict = z.infer<typeof TranscriptionVerdictSchema>;
export type TranscriptionJudge = (written: string, transcription: string, where: string) => Promise<TranscriptionVerdict>;

const asData = (text: string, tag: string) => text.replace(new RegExp(`<\\s*/\\s*${tag}\\s*>`, "gi"), `[/${tag}]`);

/** Asks the judge whether a transcription keeps the meaning of what the student wrote. */
export async function judgeTranscription(written: string, transcription: string, deps: PipelineDeps, where: string): Promise<TranscriptionVerdict> {
  const prompt = await loadPrompt("judge-transcription", 1);
  const text = `What the student wrote:\n<written>\n${asData(written, "written")}\n</written>\n\nThe reader's transcription:\n<transcription>\n${asData(transcription, "transcription")}\n</transcription>`;
  const result = await deps.llm.structured({
    role: "judge",
    model: deps.models.judge.model,
    temperature: deps.models.judge.temperature,
    system: prompt.text,
    user: [{ type: "text", text }],
    schema: TranscriptionVerdictSchema,
    schema_name: "transcription_verdict",
    prompt_version: prompt.version,
  });
  return need(result, `transcription judge (${where})`).value;
}

const fold = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export type TranscriptionRow = { row: ResponseRow; kept: boolean; reason: string };

/**
 * Every written answer (fill-in, matching and open parts) against its transcription. Identical text (spacing and case
 * aside) keeps the meaning without a judge call; an answer read as blank or unreadable loses it; the judge decides the rest.
 */
export async function transcriptionRows(rows: ResponseRow[], judge: TranscriptionJudge): Promise<TranscriptionRow[]> {
  const written = rows.filter((r) => r.response.kind === "text");
  return mapLimit(written, JUDGE_CONCURRENCY, async (row): Promise<TranscriptionRow> => {
    const gold = row.response.text!;
    if (row.read.text === null) return { row, kept: false, reason: `read as ${row.read.state}` };
    if (fold(row.read.text) === fold(gold)) return { row, kept: true, reason: "identical" };
    const verdict = await judge(gold, row.read.text, rowName(row));
    return { row, kept: verdict.same_meaning, reason: verdict.reason };
  });
}

export function transcriptionMeasure(results: TranscriptionRow[]): Measure {
  return atLeast(
    "transcription (scans and photos): written answers whose transcription keeps the meaning (judge; identical text counts without a call)",
    results.filter((r) => r.kept).length,
    results.length,
    95,
  );
}

export const JUDGE_CHECK_FILE = "fixtures/submissions/transcription-judge-check.json";

export const JudgeCheckPairSchema = z.object({
  id: z.string().min(1),
  /** What the student wrote. */
  written: z.string().min(1),
  /** A reader's transcription of it. */
  transcription: z.string().min(1),
  /** Whether the transcription keeps the meaning, decided by hand. */
  same_meaning: z.boolean(),
  /** Why, in one line. */
  why: z.string().min(1),
});
export type JudgeCheckPair = z.infer<typeof JudgeCheckPairSchema>;

/** The transcription judge's own check: hand-written (written, transcription) pairs, each known same or different. */
export async function loadJudgeCheckPairs(root: string): Promise<JudgeCheckPair[]> {
  const parsed = z.object({ pairs: z.array(JudgeCheckPairSchema).min(1) }).safeParse(JSON.parse(await readFile(path.join(root, JUDGE_CHECK_FILE), "utf8")));
  if (!parsed.success) throw new Error(`${JUDGE_CHECK_FILE}: ${z.prettifyError(parsed.error)}`);
  return parsed.data.pairs;
}

export async function transcriptionJudgeCheck(pairs: JudgeCheckPair[], deps: PipelineDeps): Promise<{ correct: number; total: number; failures: string[] }> {
  const failures: string[] = [];
  let correct = 0;
  for (const pair of pairs) {
    const verdict = await judgeTranscription(pair.written, pair.transcription, deps, `judge check ${pair.id}`);
    if (verdict.same_meaning === pair.same_meaning) correct += 1;
    else failures.push(`judge check ${pair.id}: judged ${verdict.same_meaning ? "same" : "different"} meaning, it is ${pair.same_meaning ? "the same" : "different"} (${pair.why}); judge said: ${verdict.reason}`);
  }
  return { correct, total: pairs.length, failures };
}

/* ---------- everything together ---------- */

/**
 * Scores what was identified and read for every attempt, both versions. `judge` is null when the transcription
 * judge failed its own check: transcription is then not scored, and the reason is given.
 */
export async function scoreReading(submissions: LoadedSubmissions, data: Record<SubmissionVersion, VersionData>, judge: TranscriptionJudge | null): Promise<EvalOutcome> {
  const failures: string[] = [];
  const pageIds: Record<SubmissionVersion, PageIdRow[]> = { scan: [], photo: [] };
  const detections: DetectionRow[] = [];
  const rows: ResponseRow[] = [];
  let unseen = 0;
  for (const version of VERSIONS) {
    for (const attempt of submissions.manifest.attempts) {
      const identified = data[version].identified.get(attempt.id);
      if (!identified) throw new Error(`no ${version} page identification of ${attempt.id}`);
      pageIds[version].push(...pageIdRows(attempt, version, identified));
      detections.push(detectionRow(attempt, version, identified.report));
    }
    const read = responseRows(submissions, version, data[version].readings);
    rows.push(...read.rows);
    unseen += read.unseen;
  }

  for (const r of [...pageIds.scan, ...pageIds.photo].filter((x) => !x.ok)) failures.push(`page ID ${r.version} ${r.attempt} upload ${r.upload}: placed as ${r.got}, gold is ${r.expected}`);
  for (const r of detections.filter((x) => !x.ok)) failures.push(`detection ${r.version} ${r.attempt}: reported ${r.got}; gold ${r.expected}`);
  for (const r of rows.filter((x) => x.response.kind === "option" && !optionRight(x))) {
    const read = r.read.state === "answered" ? `option ${r.read.option}` : r.read.state;
    failures.push(`${isChanged(r) ? "changed answer" : "option"} ${rowName(r)}: read ${read}, circled ${r.response.option}${isChanged(r) ? ` (struck out ${r.response.changed_from})` : ""}`);
  }
  for (const r of rows.filter((x) => x.response.kind === "blank" && x.read.state === "answered")) failures.push(`blank ${rowName(r)} read as an answer: ${r.read.option ?? r.read.text}`);
  for (const r of rows.filter((x) => x.response.kind === "text" && x.read.state === "blank")) failures.push(`written answer ${rowName(r)} read as blank`);

  const measures: Measure[] = [
    pageIdMeasure(pageIds.scan, "scan"),
    pageIdMeasure(pageIds.photo, "photo"),
    detectionMeasure(detections, unseen),
    optionMeasure(rows, "scan"),
    optionMeasure(rows, "photo"),
    changedMeasure(rows),
    ...blankMeasures(rows),
  ];

  if (judge === null) {
    failures.push("the transcription judge failed its own check, so transcription was not scored");
    return { measures, failures };
  }
  const transcriptions = await transcriptionRows(rows, judge);
  for (const t of transcriptions.filter((x) => !x.kept)) failures.push(`transcription ${rowName(t.row)} does not keep the meaning: ${t.reason}`);
  measures.push(transcriptionMeasure(transcriptions));
  return { measures, failures };
}
