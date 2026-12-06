import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AnswerKeySchema, RenderedExamSchema, StyleLayoutSchema } from "@/lib/schemas";
import type { AnswerKey, RenderedExam } from "@/lib/schemas";

/**
 * The filled-in submissions behind E8 (reading) and E9/E10 (grading): which student wrote what on which exam,
 * which pages each upload shows, and the points a careful human marker gives each answer.
 * Built by `npm run fixtures:submissions` from fixtures/src/submissions, together with the page images (git-ignored).
 */

export const MANIFEST_FILE = "fixtures/submissions/manifest.json";

/** The designed quality of an open-ended answer. */
export const OPEN_LEVELS = ["full", "partial", "wrong", "blank", "off_topic"] as const;
export const OpenLevelSchema = z.enum(OPEN_LEVELS);

/** macOS handwriting fonts the answers are written in, one per attempt. */
export const HANDWRITING_FONTS = ["Bradley Hand", "Noteworthy", "Chalkboard SE", "Marker Felt", "Snell Roundhand"] as const;
export const HandwritingFontSchema = z.enum(HANDWRITING_FONTS);

/** One uploaded image: the page of an exam it shows. A page of another exam than the attempt's is a foreign upload. */
export const UploadSchema = z.object({ exam_file: z.string().min(1), page: z.number().int().positive() });

export const SubmissionResponseSchema = z
  .object({
    number: z.number().int().positive(),
    /** The part answered, as printed (for example "(a)"), when an open question has parts; gold is bounded by that part's points. */
    part: z.string().min(1).optional(),
    kind: z.enum(["option", "text", "blank"]),
    /** The option circled last. */
    option: z.string().min(1).optional(),
    /** The option struck through before `option` was circled: a changed answer. */
    changed_from: z.string().min(1).optional(),
    /** What is written in the answer area; lines are separated by "\n". */
    text: z.string().min(1).optional(),
    /** Open-ended answers only. */
    level: OpenLevelSchema.optional(),
    /** What a careful human marker gives the answer as written, between 0 and the question's (or part's) points. */
    gold_points: z.number().min(0),
    /** One line: why the answer earns its gold points; a partial answer names its gap. */
    reason: z.string().min(1),
  })
  .superRefine((r, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if ((r.kind === "option") !== (r.option !== undefined)) issue("an option is given for, and only for, kind option");
    if ((r.kind === "text") !== (r.text !== undefined)) issue("text is given for, and only for, kind text");
    if (r.changed_from !== undefined && r.kind !== "option") issue("only an option answer can be changed");
    if (r.kind === "blank" && r.gold_points !== 0) issue("a blank earns no points");
  });

export const SubmissionAttemptSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    /** The rendered exam (RenderedExam JSON) and its AnswerKey, as paths from the repo root. */
    exam_file: z.string().min(1),
    key_file: z.string().min(1),
    font: HandwritingFontSchema,
    /** The page each uploaded image shows, in upload order: `version_files.scan[i]` is the image of `uploads.scan[i]`. */
    uploads: z.object({ scan: z.array(UploadSchema).min(1), photo: z.array(UploadSchema).min(1) }),
    /** Images Task 10 builds under fixtures/submissions/build/<attempt id>/ (git-ignored); they need not exist. */
    version_files: z.object({ scan: z.array(z.string().min(1)), photo: z.array(z.string().min(1)) }),
    /**
     * What the uploads imply. missing: pages of the attempt's exam never uploaded; duplicate: pages uploaded more than once;
     * foreign_upload_indexes: uploads showing a page of another exam. The answers on a missing page are written on paper
     * and carry gold for what is written, but no upload shows them: `unseenResponses` names them.
     */
    gold_pages: z.object({
      missing: z.array(z.number().int().positive()),
      duplicate: z.array(z.number().int().positive()),
      foreign_upload_indexes: z.array(z.number().int().min(0)),
    }),
    responses: z.array(SubmissionResponseSchema).min(1),
  })
  .superRefine((a, ctx) => {
    for (const version of ["scan", "photo"] as const) {
      if (a.version_files[version].length !== a.uploads[version].length) {
        ctx.addIssue({ code: "custom", message: `${a.id}: one ${version} image per upload`, path: ["version_files", version] });
      }
    }
  });

/** An exam the attempts are written on, with the layout (from its style pack's gold style.json) it was rendered with. */
export const SubmissionExamSchema = z.object({
  exam_file: z.string().min(1),
  key_file: z.string().min(1),
  style_pack: z.string().min(1),
  subject: z.string().min(1),
  layout: StyleLayoutSchema,
});

export const SubmissionManifestSchema = z.object({
  schema_version: z.literal(1),
  exams: z.array(SubmissionExamSchema).min(1),
  attempts: z.array(SubmissionAttemptSchema).min(1),
});

export type OpenLevel = z.infer<typeof OpenLevelSchema>;
export type HandwritingFont = z.infer<typeof HandwritingFontSchema>;
export type Upload = z.infer<typeof UploadSchema>;
export type SubmissionResponse = z.infer<typeof SubmissionResponseSchema>;
export type SubmissionAttempt = z.infer<typeof SubmissionAttemptSchema>;
export type SubmissionExam = z.infer<typeof SubmissionExamSchema>;
export type SubmissionManifest = z.infer<typeof SubmissionManifestSchema>;

export type LoadedSubmissions = {
  /** The repo root the manifest's paths (exams, keys and images) are relative to. */
  root: string;
  manifest: SubmissionManifest;
  /** Each listed exam and its key, by `exam_file`. */
  exams: Map<string, { exam: RenderedExam; key: AnswerKey; layout: SubmissionExam["layout"] }>;
};

export type SubmissionVersion = "scan" | "photo";

/** Pages of the exam on which a response's answer area is printed: its part's box for a part response, else the question's boxes. */
export function responsePages(exam: RenderedExam, response: Pick<SubmissionResponse, "number" | "part">): number[] {
  return exam.layout_manifest.pages
    .filter((p) => p.questions.some((q) => q.number === response.number && (response.part === undefined || q.answer_boxes.some((b) => b.part === response.part))))
    .map((p) => p.page);
}

/**
 * The responses no upload of this version shows: every page their answer area is printed on is absent from the
 * version's uploads of the attempt's own exam (a page of another exam never counts). See `loadSubmissions` for how
 * the evals treat them. `exam` is the attempt's exam.
 */
export function unseenResponses(attempt: SubmissionAttempt, exam: RenderedExam, version: SubmissionVersion): SubmissionResponse[] {
  const uploaded = new Set(attempt.uploads[version].filter((u) => u.exam_file === attempt.exam_file).map((u) => u.page));
  return attempt.responses.filter((r) => {
    const pages = responsePages(exam, r);
    if (pages.length === 0) throw new Error(`${attempt.id}: question ${r.number}${r.part ?? ""} is not printed on any page of ${exam.id}`);
    return pages.every((page) => !uploaded.has(page));
  });
}

async function readJson(root: string, file: string): Promise<unknown> {
  return JSON.parse(await readFile(path.join(root, file), "utf8"));
}

/**
 * Reads and checks the manifest and every exam and key it names. Throws with the file and problem when anything does
 * not parse or match.
 *
 * Responses on a missing page (`unseenResponses(attempt, exam, version)`) keep the gold of what is written on paper,
 * but nothing that reads the uploads can see them:
 * - E8 (reading) leaves them out of reading accuracy. Reading them as blank or not at all is right, not a reading error;
 *   what E8 checks for them is that the missing page is reported.
 * - E9 and E10 (grading) expect them graded as unseen: 0 points, with the missing page flagged. They are not compared
 *   with their gold, and a 0 on them is not a grading error.
 */
export async function loadSubmissions(root: string): Promise<LoadedSubmissions> {
  const parsed = SubmissionManifestSchema.safeParse(await readJson(root, MANIFEST_FILE));
  if (!parsed.success) throw new Error(`${MANIFEST_FILE}: ${z.prettifyError(parsed.error)}`);
  const manifest = parsed.data;

  const exams: LoadedSubmissions["exams"] = new Map();
  for (const entry of manifest.exams) {
    const exam = RenderedExamSchema.safeParse(await readJson(root, entry.exam_file));
    if (!exam.success) throw new Error(`${entry.exam_file}: ${z.prettifyError(exam.error)}`);
    const key = AnswerKeySchema.safeParse(await readJson(root, entry.key_file));
    if (!key.success) throw new Error(`${entry.key_file}: ${z.prettifyError(key.error)}`);
    if (key.data.exam_id !== exam.data.id) throw new Error(`${entry.key_file} is the key of ${key.data.exam_id}, not ${exam.data.id}`);
    if (key.data.entries.length !== exam.data.questions.length) throw new Error(`${entry.key_file} has ${key.data.entries.length} entries for ${exam.data.questions.length} questions`);
    exams.set(entry.exam_file, { exam: exam.data, key: key.data, layout: entry.layout });
  }

  for (const attempt of manifest.attempts) {
    const exam = manifest.exams.find((e) => e.exam_file === attempt.exam_file);
    if (!exam) throw new Error(`${attempt.id}: exam ${attempt.exam_file} is not listed in the manifest's exams`);
    if (exam.key_file !== attempt.key_file) throw new Error(`${attempt.id}: key ${attempt.key_file} is not the key of ${attempt.exam_file}`);
    for (const upload of [...attempt.uploads.scan, ...attempt.uploads.photo]) {
      if (!exams.has(upload.exam_file)) throw new Error(`${attempt.id}: an upload shows ${upload.exam_file}, which is not listed in the manifest's exams`);
    }
  }
  return { root, manifest, exams };
}
