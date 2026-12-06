/**
 * Builds the filled-in submission fixtures behind E8, E9 and E10:
 *   npm run fixtures:submissions
 * Renders each exam in fixtures/src/submissions/exams.ts with renderExam (Chrome; no model is called) using its
 * style pack's gold layout, writes the RenderedExam and AnswerKey to fixtures/submissions/exams/, then writes
 * fixtures/submissions/manifest.json with every attempt, its uploads and its gold points. These are committed.
 *
 * Then it draws every upload of every attempt as a page image (fixtures/src/submissions/images.ts), in the
 * attempt's handwriting font: a 150 dpi PNG scan with light noise, and a JPEG phone photo (turned, tilted, in
 * perspective, shadowed and blurred). The images go to fixtures/submissions/build/ (git-ignored), which is
 * emptied first. A foreign upload shows the other exam's page with nothing written on it.
 *
 * Everything is byte-stable: a rerun on the same machine rewrites identical files, images included.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { renderExam } from "../lib/pipeline/render-exam";
import { screenshotPages, withChrome } from "../lib/render/chrome";
import type { Marks } from "../lib/render/exam-html";
import { AnswerKeySchema, ExamSchema, StyleProfileSchema, isObjectiveType } from "../lib/schemas";
import { MANIFEST_FILE, OPEN_LEVELS, SubmissionManifestSchema, loadSubmissions } from "../evals/lib/submissions";
import type { SubmissionManifest, SubmissionVersion } from "../evals/lib/submissions";
import { buildAttempts } from "./src/submissions/attempts";
import type { BuiltExam } from "./src/submissions/attempts";
import { SUBMISSION_EXAMS } from "./src/submissions/exams";
import { FONT_DIRS, FONT_FILES, PHOTO_DPI, PHOTO_TURNS, SCAN_DPI, filledExamHtml, marksFor, missingFonts, photoImage, photoSettings, scanImage } from "./src/submissions/images";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXAMS_DIR = "fixtures/submissions/exams";
const BUILD_DIR = "fixtures/submissions/build";

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(path.join(ROOT, file)), { recursive: true });
  await writeFile(path.join(ROOT, file), `${JSON.stringify(value, null, 2)}\n`);
}

function parsed<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${what}: ${z.prettifyError(result.error)}`);
  return result.data;
}

/** Draws every upload of every attempt in the committed manifest, scan and photo. */
async function buildImages(): Promise<void> {
  const missing = missingFonts();
  if (missing.length > 0) {
    throw new Error(
      `Cannot draw the submission images: handwriting font${missing.length === 1 ? "" : "s"} not installed: ${missing.map((f) => `${f} (${FONT_FILES[f]})`).join(", ")}. ` +
        `Looked in ${FONT_DIRS.join(" and ")}; these fonts ship with macOS.`,
    );
  }
  const submissions = await loadSubmissions(ROOT);
  const ids = new Set(submissions.manifest.attempts.map((a) => a.id));
  for (const id of Object.keys(PHOTO_TURNS)) if (!ids.has(id)) throw new Error(`PHOTO_TURNS names ${id}, which is not an attempt in ${MANIFEST_FILE}`);
  await rm(path.join(ROOT, BUILD_DIR), { recursive: true, force: true });

  const rendered = await withChrome(async (browser) => {
    const render = async (exam_file: string, dpi: number, marks: Marks, font: string | undefined) => {
      const entry = submissions.exams.get(exam_file)!;
      const pages = await screenshotPages(await filledExamHtml(entry.exam, entry.layout, marks, font), dpi, browser);
      if (pages.length !== entry.exam.layout_manifest.page_count) throw new Error(`${exam_file}: drew ${pages.length} pages, expected ${entry.exam.layout_manifest.page_count}`);
      return pages;
    };
    // Another exam's page, uploaded by mistake, carries no answers.
    const unmarked = new Map<string, Uint8Array[]>();
    const unmarkedPages = async (exam_file: string, dpi: number) => {
      const key = `${exam_file}@${dpi}`;
      if (!unmarked.has(key)) unmarked.set(key, await render(exam_file, dpi, {}, undefined));
      return unmarked.get(key)!;
    };

    let images = 0;
    for (const attempt of submissions.manifest.attempts) {
      const marks = marksFor(attempt.responses);
      for (const version of ["scan", "photo"] as SubmissionVersion[]) {
        const dpi = version === "scan" ? SCAN_DPI : PHOTO_DPI;
        const filled = await render(attempt.exam_file, dpi, marks, attempt.font);
        for (const [i, upload] of attempt.uploads[version].entries()) {
          const page = (upload.exam_file === attempt.exam_file ? filled : await unmarkedPages(upload.exam_file, dpi))[upload.page - 1]!;
          const seed = `${attempt.id}/${version}/${i}`;
          const bytes = version === "scan" ? await scanImage(page, seed) : await photoImage(page, photoSettings(seed, PHOTO_TURNS[attempt.id] ?? 0));
          const file = path.join(ROOT, attempt.version_files[version][i]!);
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, bytes);
          images += 1;
        }
      }
      console.log(`${BUILD_DIR}/${attempt.id}: ${attempt.uploads.scan.length} scans, ${attempt.uploads.photo.length} photos in ${attempt.font}${PHOTO_TURNS[attempt.id] ? `, photos turned ${PHOTO_TURNS[attempt.id]}°` : ""}`);
    }
    return images;
  });
  if (rendered.error !== null) throw new Error(`drawing the submission images: ${rendered.error}`);
  console.log(`${BUILD_DIR}: ${rendered.data} images`);
}

async function main(): Promise<void> {
  const built: BuiltExam[] = [];
  const exams: SubmissionManifest["exams"] = [];
  for (const authored of SUBMISSION_EXAMS) {
    const exam = parsed(ExamSchema, authored.exam, `exam ${authored.name}`);
    const key = parsed(AnswerKeySchema, authored.key, `answer key ${authored.name}`);
    const stylePath = path.join(ROOT, "fixtures", "packs", authored.style_pack, "style.json");
    const style = parsed(StyleProfileSchema, JSON.parse(await readFile(stylePath, "utf8")), stylePath);
    const rendered = await renderExam(exam, style.layout);
    if (rendered.error !== null) throw new Error(`rendering ${authored.name}: ${rendered.error}`);

    const exam_file = `${EXAMS_DIR}/${authored.name}.exam.json`;
    const key_file = `${EXAMS_DIR}/${authored.name}.key.json`;
    await writeJson(exam_file, rendered.data.exam);
    await writeJson(key_file, key);
    built.push({ authored, exam: rendered.data.exam, exam_file, key_file });
    exams.push({ exam_file, key_file, style_pack: authored.style_pack, subject: authored.subject, layout: style.layout });
    console.log(`${exam_file}: ${exam.questions.length} questions, ${rendered.data.exam.layout_manifest.page_count} pages`);
  }

  const manifest = parsed(SubmissionManifestSchema, { schema_version: 1, exams, attempts: buildAttempts(built) }, MANIFEST_FILE);
  await writeJson(MANIFEST_FILE, manifest);

  const examOf = new Map(built.map((b) => [b.exam_file, b.exam]));
  const responses = manifest.attempts.flatMap((a) => a.responses.map((r) => ({ r, q: examOf.get(a.exam_file)!.questions[r.number - 1]! })));
  const open = responses.filter(({ q }) => !isObjectiveType(q.type));
  const levels = OPEN_LEVELS.map((level) => `${level} ${open.filter(({ r }) => r.level === level).length}`).join(", ");
  const count = (test: (a: SubmissionManifest["attempts"][number]) => boolean) => manifest.attempts.filter(test).length;
  console.log(`${MANIFEST_FILE}: ${manifest.attempts.length} attempts, ${responses.length} responses, ${open.length} open (${levels})`);
  console.log(
    `changed answers ${responses.filter(({ r }) => r.changed_from !== undefined).length}; attempts with a missing page ${count((a) => a.gold_pages.missing.length > 0)}, ` +
      `a duplicate page ${count((a) => a.gold_pages.duplicate.length > 0)}, a foreign page ${count((a) => a.gold_pages.foreign_upload_indexes.length > 0)}`,
  );

  await buildImages();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
