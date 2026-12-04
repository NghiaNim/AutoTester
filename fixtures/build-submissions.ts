/**
 * Builds the filled-in submission fixtures behind E8, E9 and E10:
 *   npm run fixtures:submissions
 * Renders each exam in fixtures/src/submissions/exams.ts with renderExam (Chrome; no model is called) using its
 * style pack's gold layout, writes the RenderedExam and AnswerKey to fixtures/submissions/exams/, then writes
 * fixtures/submissions/manifest.json with every attempt, its uploads and its gold points.
 * The outputs are committed and byte-stable: a rerun on the same machine rewrites identical files.
 * The handwritten page images are built from the manifest separately (Task 10).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { renderExam } from "../lib/pipeline/render-exam";
import { AnswerKeySchema, ExamSchema, StyleProfileSchema, isObjectiveType } from "../lib/schemas";
import { MANIFEST_FILE, OPEN_LEVELS, SubmissionManifestSchema } from "../evals/lib/submissions";
import type { SubmissionManifest } from "../evals/lib/submissions";
import { buildAttempts } from "./src/submissions/attempts";
import type { BuiltExam } from "./src/submissions/attempts";
import { SUBMISSION_EXAMS } from "./src/submissions/exams";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXAMS_DIR = "fixtures/submissions/exams";

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(path.join(ROOT, file)), { recursive: true });
  await writeFile(path.join(ROOT, file), `${JSON.stringify(value, null, 2)}\n`);
}

function parsed<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${what}: ${z.prettifyError(result.error)}`);
  return result.data;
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
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
