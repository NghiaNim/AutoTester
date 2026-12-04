import path from "node:path";
import { describe, expect, it } from "vitest";
import { gradeObjective } from "@/lib/grade/objective";
import { isObjectiveType } from "@/lib/schemas";
import type { ExamQuestion, Reading, RenderedExam } from "@/lib/schemas";
import { HANDWRITING_FONTS, OPEN_LEVELS, loadSubmissions, unseenResponses } from "../evals/lib/submissions";
import type { LoadedSubmissions, SubmissionAttempt, SubmissionResponse } from "../evals/lib/submissions";

const root = path.resolve(import.meta.dirname, "..");

let loaded: Promise<LoadedSubmissions> | null = null;
const load = () => (loaded ??= loadSubmissions(root));

type Item = { attempt: SubmissionAttempt; response: SubmissionResponse; exam: RenderedExam; question: ExamQuestion };

function items({ manifest, exams }: LoadedSubmissions): Item[] {
  return manifest.attempts.flatMap((attempt) => {
    const exam = exams.get(attempt.exam_file)!.exam;
    return attempt.responses.map((response) => ({ attempt, response, exam, question: exam.questions.find((q) => q.number === response.number)! }));
  });
}

/** The points a response can earn: its part's points when it answers one part, else the question's. */
function maxPoints(question: ExamQuestion, part: string | undefined): number {
  if (part === undefined) return question.points;
  const found = question.parts?.find((p) => p.label === part);
  if (!found) throw new Error(`question ${question.number} has no part ${part}`);
  return found.points;
}

const where = ({ attempt, response }: Item) => `${attempt.id} q${response.number}${response.part ?? ""}`;
const isOpen = (item: Item) => !isObjectiveType(item.question.type);

type Version = "scan" | "photo";
const VERSIONS: Version[] = ["scan", "photo"];

/** What a version's uploads imply: pages of the attempt's exam never uploaded, pages uploaded twice or more, uploads of another exam. */
function impliedGoldPages(attempt: SubmissionAttempt, pageCount: number, version: Version) {
  const own = attempt.uploads[version].filter((u) => u.exam_file === attempt.exam_file).map((u) => u.page);
  const times = (page: number) => own.filter((p) => p === page).length;
  const pages = Array.from({ length: pageCount }, (_, i) => i + 1);
  return {
    missing: pages.filter((p) => times(p) === 0),
    duplicate: pages.filter((p) => times(p) > 1),
    foreign_upload_indexes: attempt.uploads[version].flatMap((u, i) => (u.exam_file === attempt.exam_file ? [] : [i])),
  };
}

/** The attempt's own pages, in the order each first appears among the uploads, are not in ascending order. */
function isShuffled(attempt: SubmissionAttempt, version: Version): boolean {
  const firsts: number[] = [];
  for (const u of attempt.uploads[version]) if (u.exam_file === attempt.exam_file && !firsts.includes(u.page)) firsts.push(u.page);
  return firsts.some((page, i) => i > 0 && page < firsts[i - 1]!);
}

describe("filled-in submission fixtures", () => {
  it("the submission manifest meets the build spec (open responses counted per part)", async () => {
    const data = await load();
    const { manifest, exams } = data;
    const all = items(data);
    // One open response per printed part: each part has its own answer area, its own reading and its own gold.
    const openPerPart = all.filter(isOpen);

    expect(manifest.attempts.length).toBeGreaterThanOrEqual(30);
    expect(all.length).toBeGreaterThanOrEqual(400);
    expect(openPerPart.length, "open responses, counted per part").toBeGreaterThanOrEqual(150);
    for (const level of OPEN_LEVELS) expect(openPerPart.filter((i) => i.response.level === level).length, `open responses at level ${level}, counted per part`).toBeGreaterThanOrEqual(20);
    expect(all.filter((i) => i.response.changed_from !== undefined).length).toBeGreaterThanOrEqual(20);

    expect(manifest.attempts.filter((a) => VERSIONS.every((v) => isShuffled(a, v))).length).toBeGreaterThanOrEqual(3);
    expect(manifest.attempts.filter((a) => a.gold_pages.missing.length > 0).length).toBeGreaterThanOrEqual(2);
    expect(manifest.attempts.filter((a) => a.gold_pages.duplicate.length > 0).length).toBeGreaterThanOrEqual(2);
    expect(manifest.attempts.filter((a) => a.gold_pages.foreign_upload_indexes.length > 0).length).toBeGreaterThanOrEqual(2);

    const outOfRange = all.filter((i) => !(i.response.gold_points >= 0 && i.response.gold_points <= maxPoints(i.question, i.response.part)));
    expect(outOfRange.map(where)).toEqual([]);
    const paidBlanks = all.filter((i) => i.response.kind === "blank" && i.response.gold_points !== 0);
    expect(paidBlanks.map(where)).toEqual([]);

    // gold_pages is exactly what each version's uploads imply, and every upload shows a real page.
    for (const attempt of manifest.attempts) {
      const pageCount = exams.get(attempt.exam_file)!.exam.layout_manifest.page_count;
      for (const version of VERSIONS) {
        expect(impliedGoldPages(attempt, pageCount, version), `${attempt.id} ${version}`).toEqual(attempt.gold_pages);
        for (const upload of attempt.uploads[version]) {
          const shown = exams.get(upload.exam_file);
          expect(shown, `${attempt.id} uploads a page of ${upload.exam_file}`).toBeDefined();
          expect(upload.page, `${attempt.id} ${version} upload of ${upload.exam_file}`).toBeLessThanOrEqual(shown!.exam.layout_manifest.page_count);
        }
      }
    }
  });

  it("flags exactly the responses on missing pages as unseen, and none on an uploaded page", async () => {
    const data = await load();
    for (const version of VERSIONS) {
      const flagged = data.manifest.attempts.flatMap((attempt) =>
        unseenResponses(attempt, data.exams.get(attempt.exam_file)!.exam, version).map((r) => `${attempt.id} q${r.number}${r.part ?? ""}`),
      );
      expect(flagged, version).toEqual([
        "tectonics-quiz-5 q20",
        "cells-final-2 q14(a)",
        "cells-final-2 q14(b)",
        "cells-final-2 q15",
        "cells-final-2 q16",
        "cells-final-2 q17",
        "calculus-midterm-3 q4(a)",
        "calculus-midterm-3 q4(b)",
        "calculus-midterm-3 q5(a)",
        "calculus-midterm-3 q5(b)",
      ]);
    }
    // Independently of the list: a response is flagged exactly when the page its question is printed on was not uploaded.
    for (const item of items(data)) {
      const pageOf = item.exam.layout_manifest.pages.find((p) => p.questions.some((q) => q.number === item.response.number))!.page;
      for (const version of VERSIONS) {
        const uploaded = item.attempt.uploads[version].some((u) => u.exam_file === item.attempt.exam_file && u.page === pageOf);
        const unseen = unseenResponses(item.attempt, item.exam, version).includes(item.response);
        expect(unseen, `${where(item)} ${version}, printed on page ${pageOf}`).toBe(!uploaded);
      }
    }
  });

  it("every attempt answers each question once, and each part of an open question with parts once, in order", async () => {
    const data = await load();
    for (const attempt of data.manifest.attempts) {
      const exam = data.exams.get(attempt.exam_file)!.exam;
      const expected = exam.questions.flatMap((q) => (!isObjectiveType(q.type) && q.parts ? q.parts.map((p) => `${q.number}${p.label}`) : [`${q.number}`]));
      expect(attempt.responses.map((r) => `${r.number}${r.part ?? ""}`), attempt.id).toEqual(expected);
    }
    for (const item of items(data)) {
      const { response: r, question: q } = item;
      if (isOpen(item)) {
        expect(r.level, where(item)).toBeDefined();
        expect(r.kind === "blank", `${where(item)}: blank exactly when the level is blank`).toBe(r.level === "blank");
        expect(r.kind, where(item)).not.toBe("option");
      } else {
        expect(r.level, where(item)).toBeUndefined();
        const labels = q.options?.map((o) => o.label) ?? null;
        if (r.kind === "option") {
          expect(labels, `${where(item)}: an option answer on a question with options`).not.toBeNull();
          expect(labels).toContain(r.option);
        }
        if (r.kind === "text") expect(labels, `${where(item)}: a written answer on a question without options`).toBeNull();
      }
      if (r.changed_from !== undefined) {
        expect(r.kind, where(item)).toBe("option");
        expect(q.options!.map((o) => o.label)).toContain(r.changed_from);
        expect(r.changed_from).not.toBe(r.option);
      }
    }
  });

  it("objective gold points are what the answer key gives the answer as written", async () => {
    const data = await load();
    const wrong: string[] = [];
    for (const item of items(data).filter((i) => !isOpen(i))) {
      const { response: r, question: q, attempt } = item;
      const entry = data.exams.get(attempt.exam_file)!.key.entries.find((e) => e.number === q.number)!;
      const reading: Reading = {
        number: q.number,
        state: r.kind === "blank" ? "blank" : "answered",
        transcription: r.kind === "text" ? r.text! : null,
        selected_option: r.kind === "option" ? r.option! : null,
        confidence: 1,
        page: null,
      };
      const points = gradeObjective(q, entry, reading).points;
      if (Math.abs(points - r.gold_points) > 1e-9) wrong.push(`${where(item)}: gold ${r.gold_points}, key gives ${points}`);
    }
    expect(wrong).toEqual([]);
  });

  it("open gold points follow the designed level", async () => {
    const data = await load();
    for (const item of items(data).filter(isOpen)) {
      const { response: r, question: q } = item;
      const max = maxPoints(q, r.part);
      if (r.level === "full") expect(r.gold_points, where(item)).toBe(max);
      if (r.level === "partial") {
        expect(r.gold_points, where(item)).toBeGreaterThan(0);
        expect(r.gold_points, where(item)).toBeLessThan(max);
      }
      if (r.level === "wrong" || r.level === "off_topic") expect(r.gold_points, where(item)).toBeLessThan(max);
      if (r.level === "blank") expect(r.text, where(item)).toBeUndefined();
      else expect(r.text?.trim(), where(item)).toBeTruthy();
    }
  });

  it("describes one scan and one photo image per upload, in a handwriting font", async () => {
    const { manifest } = await load();
    expect(new Set(manifest.attempts.map((a) => a.id)).size).toBe(manifest.attempts.length);
    expect(new Set(manifest.attempts.map((a) => a.font)).size).toBe(HANDWRITING_FONTS.length);
    for (const attempt of manifest.attempts) {
      expect(attempt.version_files.scan).toHaveLength(attempt.uploads.scan.length);
      expect(attempt.version_files.photo).toHaveLength(attempt.uploads.photo.length);
      for (const file of attempt.version_files.scan) expect(file).toMatch(new RegExp(`^fixtures/submissions/build/${attempt.id}/scan/[^/]+\\.png$`));
      for (const file of attempt.version_files.photo) expect(file).toMatch(new RegExp(`^fixtures/submissions/build/${attempt.id}/photo/[^/]+\\.jpg$`));
    }
  });

  it("every written answer fits the printed answer area it is written in", async () => {
    const data = await load();
    const tooLong: string[] = [];
    for (const item of items(data)) {
      const { response: r, exam } = item;
      if (r.text === undefined) continue;
      const boxes = exam.layout_manifest.pages.flatMap((p) => p.questions).find((q) => q.number === r.number)?.answer_boxes ?? [];
      const box = boxes.find((b) => b.part === (r.part ?? null)) ?? (r.part === undefined ? boxes[0] : undefined);
      if (!box) {
        tooLong.push(`${where(item)}: no answer area printed`);
        continue;
      }
      const room = handwritingRoom(box);
      const needed = wrappedLines(r.text, room.charsPerLine);
      if (needed > room.lines) tooLong.push(`${where(item)}: needs ${needed} lines of ${room.charsPerLine} characters, the area holds ${room.lines}`);
    }
    expect(tooLong).toEqual([]);
  });
});

/**
 * Handwriting is set at 20 px on 28 px lines. Chalkboard SE, the widest of the five fonts, measured about 9.3 px a
 * character on these answers in Chrome; 11 px leaves room for wide words. A part label takes the left 40 px.
 */
const LINE_PX = 28;
const CHAR_PX = 11;
const INDENT_PX = 40;

function handwritingRoom(box: { width: number; height: number }): { lines: number; charsPerLine: number } {
  const px = (pt: number) => (pt * 96) / 72;
  return { lines: Math.max(1, Math.floor(px(box.height) / LINE_PX)), charsPerLine: Math.floor((px(box.width) - INDENT_PX) / CHAR_PX) };
}

/** Lines the text takes when each written line wraps at word boundaries. */
function wrappedLines(text: string, charsPerLine: number): number {
  return text.split("\n").reduce((total, line) => {
    let lines = 1;
    let used = 0;
    for (const word of line.trim().split(/\s+/)) {
      const add = used === 0 ? word.length : used + 1 + word.length;
      if (add <= charsPerLine) used = add;
      else {
        lines += 1 + Math.floor(Math.max(0, word.length - 1) / charsPerLine);
        used = word.length % charsPerLine || charsPerLine;
      }
    }
    return total + lines;
  }, 0);
}
