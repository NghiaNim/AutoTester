import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  blankMeasures,
  changedMeasure,
  detectionMeasure,
  detectionRow,
  loadJudgeCheckPairs,
  optionMeasure,
  pageIdMeasure,
  pageIdRows,
  partTexts,
  readAnswer,
  responseRows,
  scoreReading,
  transcriptionJudgeCheck,
} from "@/evals/lib/reading-score";
import type { Identified, ResponseRow, TranscriptionJudge } from "@/evals/lib/reading-score";
import { loadSubmissions, unseenResponses } from "@/evals/lib/submissions";
import type { LoadedSubmissions, SubmissionAttempt, SubmissionResponse, SubmissionVersion } from "@/evals/lib/submissions";
import { identifyPages } from "@/lib/pipeline/read-submission";
import { screenshotPages, withChrome } from "@/lib/render/chrome";
import { examHtml } from "@/lib/render/exam-html";
import type { ExamQuestion, PageReport, Reading, ReadingSet, RenderedExam } from "@/lib/schemas";
import { FONT_FILES, PHOTO_DPI, PHOTO_TURNS, filledExamHtml, marksFor, missingFonts, photoImage, photoSettings, scanImage } from "../fixtures/src/submissions/images";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { LETTER_LAYOUT, mcExam } from "./helpers/sample-exam";

const root = path.resolve(import.meta.dirname, "..");
let loaded: Promise<LoadedSubmissions> | null = null;
const load = () => (loaded ??= loadSubmissions(root));
const VERSIONS: SubmissionVersion[] = ["scan", "photo"];

/* ---------- gold as a perfect reader and page identifier would report it ---------- */

/** The identification gold implies: the first copy of each own page placed, later copies duplicates, other exams' pages foreign. */
function goldIdentified(attempt: SubmissionAttempt, version: SubmissionVersion): Identified {
  const seen = new Set<number>();
  const pageForUpload = attempt.uploads[version].map((u) => {
    if (u.exam_file !== attempt.exam_file || seen.has(u.page)) return null;
    seen.add(u.page);
    return u.page;
  });
  const report: PageReport = {
    expected_pages: 0,
    missing: attempt.gold_pages.missing,
    duplicate: attempt.gold_pages.duplicate,
    foreign: attempt.gold_pages.foreign_upload_indexes.map((upload_index) => ({ upload_index, reason: "belongs to another exam" })),
  };
  return { pageForUpload, report };
}

/** What a perfect reader returns for one question from the attempt's gold responses; a question on a missing page is unreadable. */
function goldReading(q: ExamQuestion, responses: SubmissionResponse[], unseen: Set<SubmissionResponse>): Reading {
  const mine = responses.filter((r) => r.number === q.number);
  const base = { number: q.number, confidence: 0.95, page: 1 };
  if (mine.length > 0 && mine.every((r) => unseen.has(r))) return { ...base, state: "unreadable", transcription: null, selected_option: null, confidence: 0, page: null };
  if (mine.every((r) => r.kind === "blank")) return { ...base, state: "blank", transcription: null, selected_option: null };
  if (mine[0]!.kind === "option") return { ...base, state: "answered", transcription: null, selected_option: mine[0]!.option! };
  if (mine[0]!.part === undefined) return { ...base, state: "answered", transcription: mine[0]!.text!, selected_option: null };
  const blocks = mine.map((r) => (r.kind === "text" ? `${r.part} ${r.text}` : r.part!));
  return { ...base, state: "answered", transcription: blocks.join("\n"), selected_option: null };
}

function goldReadingSet(attempt: SubmissionAttempt, exam: RenderedExam, version: SubmissionVersion): ReadingSet {
  const unseen = new Set(unseenResponses(attempt, exam, version));
  return {
    schema_version: 1,
    exam_id: exam.id,
    page_report: goldIdentified(attempt, version).report,
    readings: exam.questions.map((q) => goldReading(q, attempt.responses, unseen)),
  };
}

function perfectData(subs: LoadedSubmissions) {
  const data = {} as Record<SubmissionVersion, { identified: Map<string, Identified>; readings: Map<string, ReadingSet> }>;
  for (const version of VERSIONS) {
    data[version] = { identified: new Map(), readings: new Map() };
    for (const attempt of subs.manifest.attempts) {
      const exam = subs.exams.get(attempt.exam_file)!.exam;
      data[version].identified.set(attempt.id, goldIdentified(attempt, version));
      data[version].readings.set(attempt.id, goldReadingSet(attempt, exam, version));
    }
  }
  return data;
}

const neverCalled: TranscriptionJudge = async () => {
  throw new Error("the judge was called");
};

/* ---------- small synthetic rows ---------- */

const reading = (over: Partial<Reading>): Reading => ({ number: 1, state: "answered", transcription: null, selected_option: null, confidence: 0.9, page: 1, ...over });

function row(response: Partial<SubmissionResponse>, read: Partial<ResponseRow["read"]>, version: SubmissionVersion = "scan"): ResponseRow {
  return {
    attempt: "a-1",
    version,
    response: { number: 1, kind: "option", option: "C", gold_points: 1, reason: "r", ...response } as SubmissionResponse,
    read: { state: "answered", option: null, text: null, ...read },
  };
}

describe("E8 scoring", () => {
  it("scoring counts a changed answer right only when the new option is read", () => {
    const changed = { kind: "option" as const, option: "C", changed_from: "A" };
    const right = changedMeasure([row(changed, { option: "C" })]);
    expect(right).toMatchObject({ pass: true, value: "100.0% (1/1)" });
    // The struck-through option, no option, or the reader giving up are all wrong.
    for (const read of [{ option: "A" }, { state: "unreadable" as const }, { state: "blank" as const }]) {
      expect(changedMeasure([row(changed, read)]), JSON.stringify(read)).toMatchObject({ pass: false, value: "0.0% (0/1)" });
    }
    // An unchanged answer is not a changed answer, and a changed answer is not counted among plain options.
    expect(changedMeasure([row({ kind: "option", option: "C" }, { option: "C" })]).value).toBe("n/a (0/0)");
    expect(optionMeasure([row(changed, { option: "C" }), row({ option: "B" }, { option: "B" })], "scan").value).toBe("100.0% (1/1)");
    // 9 of 10 changed answers read right is exactly the 90% bar.
    const ten = Array.from({ length: 10 }, (_, i) => row(changed, { option: i === 0 ? "A" : "C" }));
    expect(changedMeasure(ten)).toMatchObject({ pass: true, value: "90.0% (9/10)" });
  });

  it("a real answer read as blank counts against the 1% bar", () => {
    const answers = (blanks: number) =>
      Array.from({ length: 200 }, (_, i) =>
        i % 2 === 0
          ? row({ kind: "option", option: "B" }, i < 2 * blanks ? { state: "blank" } : { option: "B" })
          : row({ kind: "text", option: undefined, text: "Brunelleschi" }, { text: "Brunelleschi" }),
      );
    const [, two] = blankMeasures(answers(2));
    expect(two).toMatchObject({ pass: true, value: "1.0% (2/200)" });
    const [, three] = blankMeasures(answers(3));
    expect(three).toMatchObject({ pass: false, value: "1.5% (3/200)" });
    // A written answer whose part comes back empty counts too.
    const [, part] = blankMeasures([row({ kind: "text", option: undefined, text: "x", part: "(b)" }, { state: "blank" })]);
    expect(part).toMatchObject({ pass: false, value: "100.0% (1/1)" });
  });

  it("no blank earns points: a blank read as an answer fails, read as blank or unreadable passes", () => {
    const blank = { kind: "blank" as const, option: undefined, gold_points: 0 };
    expect(blankMeasures([row(blank, { state: "blank" }), row(blank, { state: "unreadable" })])[0]).toMatchObject({ pass: true, value: "100.0% (2/2)" });
    expect(blankMeasures([row(blank, { state: "blank" }), row(blank, { option: "B" })])[0]).toMatchObject({ pass: false, value: "50.0% (1/2)" });
  });

  it("detection must match gold exactly", () => {
    const attempt = { id: "a-1", gold_pages: { missing: [5], duplicate: [3], foreign_upload_indexes: [6] } } as SubmissionAttempt;
    const report = (over: Partial<PageReport>): PageReport => ({
      expected_pages: 5,
      missing: [5],
      duplicate: [3],
      foreign: [{ upload_index: 6, reason: "belongs to another exam" }],
      ...over,
    });
    expect(detectionRow(attempt, "scan", report({})).ok).toBe(true);
    expect(detectionRow(attempt, "scan", report({ missing: [] })).ok).toBe(false);
    expect(detectionRow(attempt, "scan", report({ missing: [4, 5] })).ok).toBe(false);
    expect(detectionRow(attempt, "scan", report({ duplicate: [] })).ok).toBe(false);
    expect(detectionRow(attempt, "scan", report({ duplicate: [1, 3] })).ok).toBe(false);
    expect(detectionRow(attempt, "photo", report({ foreign: [] })).ok).toBe(false);
    expect(detectionRow(attempt, "photo", report({ foreign: [{ upload_index: 5, reason: "no readable page code" }] })).ok).toBe(false);
    expect(detectionRow(attempt, "photo", report({ foreign: [...report({}).foreign, { upload_index: 2, reason: "no readable page code" }] })).ok).toBe(false);
    const rows = [detectionRow(attempt, "scan", report({})), detectionRow(attempt, "photo", report({ duplicate: [] }))];
    expect(detectionMeasure(rows, 0)).toMatchObject({ pass: false, value: "50.0% (1/2)" });
  });

  it("page ID: each upload must be placed as the page it shows, a later copy as a duplicate, another exam's page as foreign", () => {
    const attempt = {
      id: "a-1",
      exam_file: "mine.json",
      uploads: { scan: [{ exam_file: "mine.json", page: 2 }, { exam_file: "mine.json", page: 1 }, { exam_file: "mine.json", page: 1 }, { exam_file: "other.json", page: 1 }] },
    } as unknown as SubmissionAttempt;
    const report: PageReport = { expected_pages: 2, missing: [], duplicate: [1], foreign: [{ upload_index: 3, reason: "belongs to another exam" }] };
    expect(pageIdRows(attempt, "scan", { pageForUpload: [2, 1, null, null], report }).map((r) => r.ok)).toEqual([true, true, true, true]);
    // The duplicate copy reported foreign (no readable code) and a foreign page placed as page 1 are both wrong.
    const wrong = pageIdRows(attempt, "scan", { pageForUpload: [2, 1, null, 1], report: { ...report, foreign: [{ upload_index: 2, reason: "no readable page code" }] } });
    expect(wrong.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(pageIdMeasure(wrong, "scan")).toMatchObject({ pass: false, value: "50.0% (2/4)" });
    // Photos pass at 98%.
    const many = Array.from({ length: 50 }, (_, i) => ({ attempt: "a", version: "photo" as const, upload: i, ok: i !== 0, expected: "", got: "" }));
    expect(pageIdMeasure(many, "photo")).toMatchObject({ pass: true, value: "98.0% (49/50)" });
    expect(pageIdMeasure(many, "scan").pass).toBe(false);
  });

  it("splits a multi-part transcription at its printed labels", () => {
    expect(partTexts("(a) 6 - 4 = 2\nso 20 mm\n(b) The plants drown.", ["(a)", "(b)"])).toEqual(["6 - 4 = 2\nso 20 mm", "The plants drown."]);
    // A part written as its label alone, or not named at all once another label is, is read as blank.
    expect(partTexts("(a) 75%\n(b)", ["(a)", "(b)"])).toEqual(["75%", null]);
    expect(partTexts("(b): fewer fish", ["(a)", "(b)"])).toEqual([null, "fewer fish"]);
    // A label inside a word (f(a)) is not a part label; labels may come out of order.
    expect(partTexts("(b) f(a) = 3\n(a) x = 1", ["(a)", "(b)"])).toEqual(["x = 1", "f(a) = 3"]);
    // A separator after the label goes, a minus sign stays; a lone dash is not an answer.
    expect(partTexts("(a): -3\n(b) —", ["(a)", "(b)"])).toEqual(["-3", null]);
    expect(partTexts("(a) - x = 4\n(b) -1/2", ["(a)", "(b)"])).toEqual(["x = 4", "-1/2"]);
    // With no label at all, the whole transcription stands for every part.
    expect(partTexts("mean 5, median 4.5", ["(a)", "(b)"])).toEqual(["mean 5, median 4.5", "mean 5, median 4.5"]);
  });

  it("reads one response from a question's reading: its option, its part's text, or blank", () => {
    const q = { number: 3, parts: [{ label: "(a)" }, { label: "(b)" }], options: null } as unknown as ExamQuestion;
    const answered = reading({ number: 3, transcription: "(a) 5/36\n(b)" });
    expect(readAnswer(answered, q, "(a)")).toEqual({ state: "answered", option: null, text: "5/36" });
    expect(readAnswer(answered, q, "(b)")).toEqual({ state: "blank", option: null, text: null });
    expect(readAnswer(reading({ number: 3, state: "unreadable", confidence: 0.2 }), q, "(a)")).toEqual({ state: "unreadable", option: null, text: null });
    const mc = { number: 1, parts: null, options: [{ label: "A" }, { label: "B" }] } as unknown as ExamQuestion;
    expect(readAnswer(reading({ selected_option: "B" }), mc, undefined)).toEqual({ state: "answered", option: "B", text: null });
  });

  it("responses on a missing page are left out of reading accuracy", async () => {
    const subs = await load();
    for (const version of VERSIONS) {
      const { rows, unseen } = responseRows(subs, version, perfectData(subs)[version].readings);
      const total = subs.manifest.attempts.reduce((n, a) => n + a.responses.length, 0);
      expect(unseen).toBe(10);
      expect(rows).toHaveLength(total - 10);
      expect(rows.some((r) => r.attempt === "cells-final-2" && r.response.number === 15)).toBe(false);
    }
  });

  it("a perfect reading of every attempt passes every measure, with no judge call for identical text", async () => {
    const subs = await load();
    const outcome = await scoreReading(subs, perfectData(subs), neverCalled);
    expect(outcome.failures).toEqual([]);
    expect(outcome.measures.length).toBeGreaterThanOrEqual(9);
    for (const m of outcome.measures) expect(m.pass, `${m.name}: ${m.value}`).toBe(true);
    const names = outcome.measures.map((m) => m.name).join("\n");
    for (const word of ["page ID (scans)", "page ID (photos)", "detection", "options (scans)", "options (photos)", "changed answers", "no blank earns points", "read as blank", "transcription"]) {
      expect(names).toContain(word);
    }
  });

  it("a transcription that changes a word goes to the judge and counts against the 95% bar", async () => {
    const subs = await load();
    const data = perfectData(subs);
    // Every text answer transcribed with one word changed: each goes to the judge, which calls it different.
    for (const version of VERSIONS) {
      for (const [id, set] of data[version].readings) {
        data[version].readings.set(id, { ...set, readings: set.readings.map((r) => (r.transcription ? { ...r, transcription: r.transcription.replace(/(\s|^)(\S+)$/, "$1CHANGED") } : r)) });
      }
    }
    const calls: string[] = [];
    const judge: TranscriptionJudge = async (written, transcription) => {
      calls.push(written);
      return { same_meaning: written.trim().toLowerCase() === transcription.trim().toLowerCase(), reason: "a word differs" };
    };
    const outcome = await scoreReading(subs, data, judge);
    const transcription = outcome.measures.find((m) => m.name.includes("transcription"))!;
    expect(transcription.pass).toBe(false);
    expect(calls.length).toBeGreaterThan(0);
    expect(outcome.failures.some((f) => f.includes("transcription") && f.includes("a word differs"))).toBe(true);
  });

  it("with no trusted judge, transcription is not scored and the reason is given", async () => {
    const subs = await load();
    const outcome = await scoreReading(subs, perfectData(subs), null);
    expect(outcome.measures.some((m) => m.name.includes("transcription"))).toBe(false);
    expect(outcome.failures.join("\n")).toMatch(/judge failed its own check/);
  });
});

describe("the transcription judge's own check", () => {
  it("has 10 hand-written pairs, some with the same meaning and some not", async () => {
    const pairs = await loadJudgeCheckPairs(root);
    expect(pairs).toHaveLength(10);
    expect(pairs.filter((p) => p.same_meaning).length).toBeGreaterThanOrEqual(4);
    expect(pairs.filter((p) => !p.same_meaning).length).toBeGreaterThanOrEqual(4);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(10);
  });

  it("passes only when the judge says same or different correctly on every pair", async () => {
    const pairs = await loadJudgeCheckPairs(root);
    const truthful = new Map(pairs.map((p) => [`${p.written}\u0000${p.transcription}`, p.same_meaning]));
    const textOf = (user: string) => {
      const written = /<written>\n([\s\S]*?)\n<\/written>/.exec(user)![1]!;
      const transcription = /<transcription>\n([\s\S]*?)\n<\/transcription>/.exec(user)![1]!;
      return `${written}\u0000${transcription}`;
    };
    const sound = fakeLlm({ transcription_verdict: (request) => ({ same_meaning: truthful.get(textOf(sound.textOf(request)))!, reason: "checked" }) });
    expect(await transcriptionJudgeCheck(pairs, fakeDeps(sound))).toMatchObject({ correct: 10, total: 10, failures: [] });
    expect(sound.requests.every((r) => r.role === "judge" && r.prompt_version === "judge-transcription.v1")).toBe(true);

    const yes = fakeLlm({ transcription_verdict: { same_meaning: true, reason: "close enough" } });
    const check = await transcriptionJudgeCheck(pairs, fakeDeps(yes));
    expect(check.correct).toBe(pairs.filter((p) => p.same_meaning).length);
    expect(check.failures).toHaveLength(pairs.filter((p) => !p.same_meaning).length);
  });
});

describe("submission images", () => {
  it("identifyPages decodes a 90°- and a 180°-rotated photo", async () => {
    const subs = await load();
    const entry = subs.exams.get("fixtures/submissions/exams/tectonics-quiz.exam.json")!;
    const html = await filledExamHtml(entry.exam, entry.layout, {}, undefined);
    const shots = await withChrome((browser) => screenshotPages(html, PHOTO_DPI, browser));
    expect(shots.error).toBeNull();
    const page = shots.data![0]!;
    for (const turn of [90, 180] as const) {
      const settings = photoSettings(`test-${turn}`, turn);
      expect(settings.turn).toBe(turn);
      const photo = await photoImage(page, settings);
      const meta = await sharp(photo).metadata();
      expect(meta.format).toBe("jpeg");
      if (turn === 90) expect(meta.width!).toBeGreaterThan(meta.height!);
      else expect(meta.height!).toBeGreaterThan(meta.width!);
      const identified = await identifyPages(entry.exam, [{ name: `turned-${turn}.jpg`, mime: "image/jpeg", bytes: photo }]);
      expect(identified.error, `turned ${turn}`).toBeNull();
      expect(identified.data!.pageForUpload, `turned ${turn}`).toEqual([1]);
      expect(identified.data!.report).toEqual({ expected_pages: 5, missing: [2, 3, 4, 5], duplicate: [], foreign: [] });
    }
  });

  it("one attempt's photos are turned 90° and another's 180°", async () => {
    const { manifest } = await load();
    const ids = new Set(manifest.attempts.map((a) => a.id));
    const turns = Object.entries(PHOTO_TURNS);
    expect(turns.map(([, t]) => t).sort()).toEqual([180, 90]);
    for (const [id] of turns) expect(ids.has(id), id).toBe(true);
  });

  it("photo settings are seeded and stay in range: tilt 2 to 8 degrees either way, blur 0.5 to 1.2, JPEG quality 60 to 75", () => {
    expect(photoSettings("a/photo/0", 0)).toEqual(photoSettings("a/photo/0", 0));
    expect(photoSettings("a/photo/0", 0)).not.toEqual(photoSettings("a/photo/1", 0));
    const all = Array.from({ length: 200 }, (_, i) => photoSettings(`seed-${i}`, 0));
    for (const s of all) {
      expect(Math.abs(s.tilt)).toBeGreaterThanOrEqual(2);
      expect(Math.abs(s.tilt)).toBeLessThanOrEqual(8);
      expect(s.blur).toBeGreaterThanOrEqual(0.5);
      expect(s.blur).toBeLessThanOrEqual(1.2);
      expect(Number.isInteger(s.quality)).toBe(true);
      expect(s.quality).toBeGreaterThanOrEqual(60);
      expect(s.quality).toBeLessThanOrEqual(75);
      expect(s.keystone).toBeGreaterThan(0);
      expect(s.shadow).toBeGreaterThan(0);
    }
    expect(all.some((s) => s.tilt < 0) && all.some((s) => s.tilt > 0)).toBe(true);
  });

  it("scan and photo images are byte-stable: the same page and seed give the same bytes", async () => {
    const page = await sharp({ create: { width: 425, height: 550, channels: 3, background: "#ffffff" } })
      .composite([{ input: Buffer.from('<svg width="425" height="550"><rect x="40" y="40" width="200" height="30" fill="#000"/></svg>'), left: 0, top: 0 }])
      .png()
      .toBuffer();
    const scanA = await scanImage(new Uint8Array(page), "a/scan/0");
    const scanB = await scanImage(new Uint8Array(page), "a/scan/0");
    expect(Buffer.from(scanA).equals(Buffer.from(scanB))).toBe(true);
    expect(Buffer.from(scanA).equals(Buffer.from(await scanImage(new Uint8Array(page), "a/scan/1")))).toBe(false);
    expect((await sharp(scanA).metadata()).format).toBe("png");
    const settings = photoSettings("a/photo/0", 0);
    const photoA = await photoImage(new Uint8Array(page), settings);
    const photoB = await photoImage(new Uint8Array(page), settings);
    expect(Buffer.from(photoA).equals(Buffer.from(photoB))).toBe(true);
  });

  it("marks follow the attempt: circled and struck-through options, each part written in its own row, blanks left empty", async () => {
    const subs = await load();
    const attempt = subs.manifest.attempts.find((a) => a.responses.some((r) => r.changed_from) && a.responses.some((r) => r.part))!;
    const marks = marksFor(attempt.responses);
    for (const r of attempt.responses) {
      if (r.kind === "option") expect(marks[r.number], `q${r.number}`).toMatchObject({ option: r.option, ...(r.changed_from ? { crossed: r.changed_from } : {}) });
      if (r.kind === "text" && r.part) expect(marks[r.number]?.parts?.[r.part]).toBe(r.text);
      if (r.kind === "text" && !r.part) expect(marks[r.number]?.text).toBe(r.text);
      if (r.kind === "blank" && !r.part) expect(marks[r.number]).toBeUndefined();
      if (r.kind === "blank" && r.part) expect(marks[r.number]?.parts?.[r.part]).toBeUndefined();
    }
  });

  it("the builder names every handwriting font whose file is missing", () => {
    expect(missingFonts(["/nonexistent-font-dir"])).toEqual(Object.keys(FONT_FILES));
  });
});

describe("exam HTML marks for submissions", () => {
  const exam = mcExam(3);

  it("draws a changed answer: the first choice struck through, the final one circled", () => {
    const html = examHtml(exam, LETTER_LAYOUT, { marks: { 1: { option: "C", crossed: "A" } } });
    expect(html.match(/class="mark-circle"/g)).toHaveLength(1);
    expect(html.match(/class="mark-crossed"/g)).toHaveLength(1);
    expect(html.indexOf('class="mark-crossed"')).toBeLessThan(html.indexOf('class="mark-circle"'));
  });

  it("writes each part's answer in that part's row, in the given handwriting font", () => {
    const parted = {
      ...exam,
      questions: [
        {
          ...exam.questions[0]!,
          type: "short_answer",
          options: null,
          parts: [
            { label: "(a)", prompt_md: "First.", points: 1 },
            { label: "(b)", prompt_md: "Second.", points: 1 },
          ],
          answer_space: { kind: "box", lines: 8 },
        },
      ],
      total_points: 2,
    } as typeof exam;
    const html = examHtml(parted, LETTER_LAYOUT, { marks: { 1: { parts: { "(a)": "alpha answer", "(b)": "beta answer" } } }, handwritingFont: "Noteworthy" });
    const rowA = html.slice(html.indexOf('data-part="(a)"'), html.indexOf('data-part="(b)"'));
    const rowB = html.slice(html.indexOf('data-part="(b)"'));
    expect(rowA).toContain("alpha answer");
    expect(rowA).not.toContain("beta answer");
    expect(rowB).toContain("beta answer");
    expect(html).toMatch(/\.handwriting \{ font-family: "Noteworthy"/);
    expect(examHtml(parted, LETTER_LAYOUT, {})).not.toMatch(/\.handwriting \{ font-family: "Noteworthy"/);
  });
});
