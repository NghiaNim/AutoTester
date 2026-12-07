import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { avoidFromBlock, avoidFromQuestion, extractStyle, gradeAttempt, identifyPages, ingestMaterials, pageImages, planExam, readSubmissionWithPages, renderAnswerKey, renderExam, writeExam } from "@/lib/pipeline";
import type { AvoidText, InputFile, PipelineDeps } from "@/lib/pipeline";
import { AnswerKeySchema, MaterialSetSchema, ReadingSetSchema, RenderedExamSchema, StyleProfileSchema, formatPoints, sectionPoints, typeRuns } from "@/lib/schemas";
import type { MaterialSet, PageReport, ReadingSet, StyleProfile } from "@/lib/schemas";
import { printPdf, withChrome } from "@/lib/render/chrome";
import { Result, err, ok } from "@/lib/utils/result";
import { CourseSchema, discoverCourse, ignoredFiles, photoSamples, unlistedFiles } from "./course";
import type { Course } from "./course";
import { pastQuestionTexts, readSample } from "./past-questions";
import { reportHtml } from "./report";
import { sheetCsv, sheetHtml, sheetRows } from "./score-sheet";
import { isOwnerEdited, loadInput, openWorkspace, outsideCourse, writeConfirmed, writeGenerated } from "./workspace";
import type { Workspace } from "./workspace";

export type StudyIo = { deps: PipelineDeps; log: (line: string) => void };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const PREP_FIRST = "run `npm run study -- prep <course folder>` first";

/** Runs one step and logs `ok <step> (<s>s)` when it succeeds. */
async function step<T>(io: StudyIo, name: string, run: () => Promise<Result<T>>): Promise<Result<T>> {
  const t0 = performance.now();
  const result = await run();
  if (result.error === null) io.log(`ok ${name} (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
  return result;
}

async function readJson<T>(file: string, schema: z.ZodType<T>, fix: string): Promise<Result<T>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    return err(`${file} could not be read: ${message(e)}. ${fix}`, 422);
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err(`${file} is not valid: ${parsed.error.message}. ${fix}`, 422);
}

const pretty = (data: unknown) => JSON.stringify(data, null, 2);

async function loadCourse(ws: Workspace): Promise<Result<Course>> {
  const file = path.join(ws.dir, "course.json");
  if (existsSync(file)) return readJson(file, CourseSchema, "Fix it, or delete it and rerun prep to rebuild it.");
  const course = CourseSchema.safeParse(await discoverCourse(ws.dir));
  if (!course.success) {
    return err(
      `${ws.dir} needs at least one past exam (a file whose name has exam, midterm, final, quiz, test or practice) and one lecture file (.pdf, .docx, .pptx, .png or .jpg). Add them, or write ${file} yourself.`,
      422,
    );
  }
  await writeFile(file, pretty(course.data));
  return ok(course.data);
}

async function missingFiles(ws: Workspace, files: string[]): Promise<string | null> {
  const missing = files.filter((f) => !existsSync(path.join(ws.dir, f)));
  return missing.length > 0 ? `course.json lists ${missing.join(", ")}, which ${missing.length > 1 ? "are" : "is"} not in ${ws.dir}. Fix course.json or restore the file.` : null;
}

/** Keeps a generated file the owner edited (or any existing one) unless `redo`; otherwise makes it with `make` and records it. */
async function generated<T>(ws: Workspace, io: StudyIo, name: string, redo: boolean, schema: z.ZodType<T>, make: () => Promise<Result<T>>): Promise<Result<T>> {
  const file = path.join(ws.study, name);
  if (existsSync(file) && !redo) {
    const edited = await isOwnerEdited(ws, name);
    const kept = await readJson(file, schema, "Fix it, or rerun prep with --redo to rebuild it.");
    if (kept.error === null) io.log(`kept study/${name}${edited ? " (your edits)" : ""}; rerun with --redo to rebuild it`);
    return kept;
  }
  const made = await step(io, name, make);
  if (made.error !== null) return made;
  await writeGenerated(ws, name, pretty(made.data));
  return made;
}

const PastQuestionsSchema = z.object({
  schema_version: z.literal(1),
  samples: z.array(z.object({ file: z.string(), questions: z.array(z.string()) })),
});
type PastQuestions = z.infer<typeof PastQuestionsSchema>;
const RoundsSchema = z.record(z.string(), z.number().int().positive());

async function readPastQuestions(ws: Workspace, course: Course, deps: PipelineDeps): Promise<Result<PastQuestions>> {
  const samples: PastQuestions["samples"] = [];
  for (const name of course.samples) {
    const pages = await readSample(await loadInput(ws, name), deps);
    if (pages.error !== null) return pages;
    samples.push({ file: name, questions: pastQuestionTexts(pages.data) });
  }
  return ok({ schema_version: 1, samples });
}

/** One section of the structure as prep prints it: `{points}` filled in, `{topic}` (it varies per mock) marked. */
export function structureLine(titleTemplate: string, runs: string, points: number): string {
  const title = titleTemplate.replaceAll("{topic}", "<topic>").replaceAll("{points}", formatPoints(points));
  return titleTemplate.includes("{points}") ? `${title}: ${runs}` : `${title}: ${runs} (${formatPoints(points)} points)`;
}

function printStructure(io: StudyIo, style: StyleProfile, course: Course): void {
  for (const section of style.sections) {
    const runs = typeRuns(section).map((r) => `${r.type}×${r.count}`).join(", ");
    io.log(structureLine(section.title_template, runs, sectionPoints(section)));
  }
  io.log(`total ${formatPoints(style.total_points.value)} points, ${formatPoints(style.time_limit.minutes)} minutes, primary sample ${course.samples[0]}`);
  io.log("the first sample is primary; reorder `course.json` to change it");
}

function printUnits(io: StudyIo, materials: MaterialSet): void {
  const chunkById = new Map(materials.chunks.map((c) => [c.id, c]));
  const units = new Map<string, { topics: string[]; pages: Set<string> }>();
  for (const topic of materials.topics) {
    const unit = units.get(topic.unit) ?? { topics: [], pages: new Set<string>() };
    unit.topics.push(`${topic.name}${topic.excluded ? " (excluded)" : ""}`);
    for (const id of topic.chunk_ids) {
      const source = chunkById.get(id)?.source;
      if (source?.kind === "file") unit.pages.add(`${source.file}:${source.page ?? ""}:${source.slide ?? ""}`);
      else if (source) unit.pages.add(id);
    }
    units.set(topic.unit, unit);
  }
  [...units].forEach(([name, u], i) => {
    io.log(`unit ${i + 1}: ${name} (${u.topics.length} topics, ${u.pages.size} pages)`);
    for (const topic of u.topics) io.log(`  - ${topic}`);
  });
}

/** Supported files in the course folder that course.json does not list, so no stage uses them. */
async function warnUnlisted(ws: Workspace, io: StudyIo, course: Course): Promise<void> {
  for (const file of await unlistedFiles(ws.dir, course)) io.log(`not in course.json (not used): ${file}`);
}

/** A kept materials.json built from other files than course.json now lists: a file added or removed since is silently ignored. */
function warnMaterialsDrift(io: StudyIo, course: Course, materials: MaterialSet): void {
  const built = [...new Set(materials.chunks.flatMap((c) => (c.source.kind === "file" ? [c.source.file] : [])))].sort();
  const listed = [...new Set(course.materials)].sort();
  if (built.join("\n") === listed.join("\n")) return;
  io.log(`study/materials.json was built from ${built.join(", ") || "no files"}; course.json lists ${listed.join(", ")}. Delete study/materials.json and rerun prep to rebuild only the materials.`);
}

/** Reads the course folder and writes study/style.json, materials.json and past-questions.json. Existing files are kept unless `redo`. */
export async function prep(courseDir: string, io: StudyIo, opts: { redo?: boolean }): Promise<Result<{ style: StyleProfile; materials: MaterialSet }>> {
  const ws = openWorkspace(courseDir);
  const redo = opts.redo === true;
  const course = await step(io, "course.json", () => loadCourse(ws));
  if (course.error !== null) return course;
  const outside = [...course.data.samples, ...course.data.materials].map((f) => outsideCourse(ws, f)).find((problem) => problem !== null);
  if (outside) return err(outside, 422);
  for (const file of await ignoredFiles(ws.dir)) io.log(`ignored: ${file} (unsupported type)`);
  await warnUnlisted(ws, io, course.data);
  io.log(`past exams: ${course.data.samples.join(", ")}`);
  io.log(`materials: ${course.data.materials.join(", ")}`);
  const missing = await missingFiles(ws, [...course.data.samples, ...course.data.materials]);
  if (missing !== null) return err(missing, 422);
  // Each photo would be read as its own past exam, so the pages of one exam would become several exams.
  const photos = photoSamples(course.data);
  if (photos.length > 1) return err(`past exams given as photos: ${photos.join(", ")}. Combine each exam's pages into one PDF (one file per exam), then rerun prep.`, 422);

  const style = await generated(ws, io, "style.json", redo, StyleProfileSchema, async () => {
    const samples = await Promise.all(course.data.samples.map((f) => loadInput(ws, f)));
    const made = await extractStyle(samples, io.deps);
    return made.error === null ? made : err(prepFailure("style.json", made.error, "past exams"), made.status);
  });
  if (style.error !== null) return style;
  printStructure(io, style.data, course.data);

  const materials = await generated(ws, io, "materials.json", redo, MaterialSetSchema, async () => {
    const files = await Promise.all(course.data.materials.map((f) => loadInput(ws, f)));
    const made = await ingestMaterials(files.map((file) => ({ kind: "file" as const, file })), io.deps);
    return made.error === null ? made : err(prepFailure("materials.json", made.error, "lecture files"), made.status);
  });
  if (materials.error !== null) return materials;
  warnMaterialsDrift(io, course.data, materials.data);
  printUnits(io, materials.data);

  const past = await generated(ws, io, "past-questions.json", redo, PastQuestionsSchema, async () => {
    const made = await readPastQuestions(ws, course.data, io.deps);
    return made.error === null ? made : err(prepFailure("past-questions.json", made.error, "past exams"), made.status);
  });
  if (past.error !== null) return past;
  return ok({ style: style.data, materials: materials.data });
}

async function loadStudy(ws: Workspace) {
  const course = await readJson(path.join(ws.dir, "course.json"), CourseSchema, PREP_FIRST);
  if (course.error !== null) return course;
  const style = await readJson(path.join(ws.study, "style.json"), StyleProfileSchema, PREP_FIRST);
  if (style.error !== null) return style;
  const materials = await readJson(path.join(ws.study, "materials.json"), MaterialSetSchema, PREP_FIRST);
  if (materials.error !== null) return materials;
  return ok({ course: course.data, style: style.data, materials: materials.data });
}

/** The lowest mock number that has no exam.json yet. */
function nextMockNumber(ws: Workspace): number {
  let n = 1;
  while (existsSync(path.join(ws.mockDir(n), "exam.json"))) n++;
  return n;
}

/** Numbers of every mock that has an exam.json. */
async function existingMocks(ws: Workspace): Promise<number[]> {
  if (!existsSync(ws.study)) return [];
  const names = await readdir(ws.study);
  return names
    .map((name) => /^mock-(\d+)$/.exec(name)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number)
    .filter((n) => existsSync(path.join(ws.mockDir(n), "exam.json")))
    .sort((a, b) => a - b);
}

async function readRounds(file: string): Promise<Result<Record<number, number>>> {
  if (!existsSync(file)) return ok({});
  const rounds = await readJson(file, RoundsSchema, "Delete it to start the failed questions again from round 1.");
  if (rounds.error !== null) return rounds;
  return ok(Object.fromEntries(Object.entries(rounds.data).map(([k, v]) => [Number(k), v])));
}

/** Writes the next mock: study/mock-<n>/ with blueprint.json, key.json, exam.pdf and exam.json (last, because it marks the number as taken). */
export async function exam(courseDir: string, io: StudyIo, opts: { questions?: number; minutes?: number }): Promise<Result<{ number: number; pdf: string; pages: number }>> {
  const ws = openWorkspace(courseDir);
  const loaded = await loadStudy(ws);
  if (loaded.error !== null) return loaded;
  const { course, style, materials } = loaded.data;
  const past = await readJson(path.join(ws.study, "past-questions.json"), PastQuestionsSchema, PREP_FIRST);
  if (past.error !== null) return past;
  await warnUnlisted(ws, io, course);
  warnMaterialsDrift(io, course, materials);

  const number = nextMockNumber(ws);
  const mockDir = ws.mockDir(number);
  const roundsFile = path.join(mockDir, "rounds.json");
  const earlier: AvoidText[] = [];
  for (const n of await existingMocks(ws)) {
    const prior = await readJson(path.join(ws.mockDir(n), "exam.json"), RenderedExamSchema, `Delete study/mock-${n} if you no longer need it.`);
    if (prior.error !== null) return prior;
    earlier.push(...prior.data.questions.map(avoidFromQuestion));
  }
  const rounds = await readRounds(roundsFile);
  if (rounds.error !== null) return rounds;

  const blueprint = planExam(style, materials, { version: number, seed: course.name, question_count: opts.questions, time_limit_minutes: opts.minutes });
  if (blueprint.error !== null) return err(`The test could not be planned: ${blueprint.error}. Check study/style.json and study/materials.json, then rerun \`npm run study -- exam <course folder>\`.`, blueprint.status);
  await mkdir(mockDir, { recursive: true });
  await writeFile(path.join(mockDir, "blueprint.json"), pretty(blueprint.data));

  const failedRounds = { ...rounds.data };
  let bumped = false;
  const written = await step(io, "write questions", () =>
    writeExam(
      blueprint.data,
      {
        style,
        materials,
        avoid: [...past.data.samples.flatMap((s) => s.questions.map(avoidFromBlock)), ...earlier],
        rounds: rounds.data,
        finishAllSlots: true,
        onSlotFailed: (slot, reason, status) => {
          // Only a draft that kept failing its checks (422) gets a fresh round; a stopped or unreachable service keeps the cached answers.
          if (status === 422) {
            failedRounds[slot] = (rounds.data[slot] ?? 1) + 1;
            bumped = true;
          }
          io.log(`question ${slot} failed: ${reason} (rerun to try again)`);
        },
      },
      io.deps,
    ),
  );
  if (bumped) await writeFile(roundsFile, pretty(failedRounds));
  if (written.error !== null) {
    return err(`mock ${number}: ${written.error}. Rerun \`npm run study -- exam <course folder>\` to retry the failed questions; it keeps mock ${number}'s number.`, written.status);
  }

  const rendered = await step(io, "render exam.pdf", () => renderExam(written.data.exam, style.layout));
  if (rendered.error !== null) {
    return err(`mock ${number}: the questions were written but exam.pdf could not be made: ${rendered.error}. Rerun the same command; the questions come from the saved model answers.`, rendered.status);
  }
  const cited = new Set(written.data.exam.questions.flatMap((q) => q.source_chunk_ids));
  await writeFile(path.join(mockDir, "sources.json"), pretty(materials.chunks.filter((c) => cited.has(c.id))));
  await writeFile(path.join(mockDir, "key.json"), pretty(written.data.key));
  await writeFile(path.join(mockDir, "exam.pdf"), rendered.data.pdf);
  await writeFile(path.join(mockDir, "exam.json"), pretty(rendered.data.exam));

  const pdf = path.relative(ws.dir, path.join(mockDir, "exam.pdf")).split(path.sep).join("/");
  const pages = rendered.data.exam.layout_manifest.page_count;
  const minutes = rendered.data.exam.time_limit_minutes;
  io.log(`mock ${number}: ${rendered.data.exam.questions.length} questions, ${pages} page${pages === 1 ? "" : "s"}, ${formatPoints(minutes)} minutes → ${pdf}`);
  return ok({ number, pdf, pages });
}

/** Wraps a failure of one of prep's generated files: what to fix, or for a cached PDF read failure the command that reads again. */
function prepFailure(file: string, error: string, what: string): string {
  const base = error.replace(/[.\s]+$/, "");
  if (error.includes("cached answers replay")) return `${file}: ${base}. Rerun with \`npm run study -- prep <course folder> --fresh\`; --fresh reads every file prep reads again, about the cost of the first prep.`;
  return `${file}: ${base}. Fix the ${what} listed in course.json and rerun prep.`;
}

/** The chunks a mock's questions cite: its own sources.json; mocks made before that fall back to the course's materials. */
export async function mockSources(ws: Workspace, mockDir: string, fix: string): Promise<Result<MaterialSet["chunks"]>> {
  const sourcesFile = path.join(mockDir, "sources.json");
  if (existsSync(sourcesFile)) return readJson(sourcesFile, MaterialSetSchema.shape.chunks, fix);
  const current = await readJson(path.join(ws.study, "materials.json"), MaterialSetSchema, PREP_FIRST);
  return current.error === null ? ok(current.data.chunks) : current;
}

/** Writes study/mock-<n>/key.pdf: the answers, solutions, rubrics and sources for a mock that `exam` already made. */
export async function key(courseDir: string, n: number, io: StudyIo): Promise<Result<{ pdf: string }>> {
  const ws = openWorkspace(courseDir);
  const mockDir = ws.mockDir(n);
  const fix = `Run \`npm run study -- exam <course folder>\` to make mock ${n}.`;
  const style = await readJson(path.join(ws.study, "style.json"), StyleProfileSchema, PREP_FIRST);
  if (style.error !== null) return style;
  const mock = await readJson(path.join(mockDir, "exam.json"), RenderedExamSchema, fix);
  if (mock.error !== null) return mock;
  const answers = await readJson(path.join(mockDir, "key.json"), AnswerKeySchema, fix);
  if (answers.error !== null) return answers;

  const sources = await mockSources(ws, mockDir, fix);
  if (sources.error !== null) return sources;

  const printed = await step(io, "render key.pdf", () => renderAnswerKey(mock.data, answers.data, sources.data, style.data.layout));
  if (printed.error !== null) return err(`mock ${n}: key.pdf could not be made: ${printed.error}. Rerun \`npm run study -- key <course folder> ${n}\`.`, printed.status);
  await writeFile(path.join(mockDir, "key.pdf"), printed.data.pdf);
  const pdf = path.relative(ws.dir, path.join(mockDir, "key.pdf")).split(path.sep).join("/");
  io.log(`key ${n}: ${pdf}`);
  return ok({ pdf });
}

/** Writes study/mock-<n>/score-sheet.csv and score-sheet.pdf for marking a mock by hand. No model calls. */
export async function sheet(courseDir: string, n: number, io: Pick<StudyIo, "log">): Promise<Result<{ pdf: string; csv: string }>> {
  const ws = openWorkspace(courseDir);
  const mockDir = ws.mockDir(n);
  const style = await readJson(path.join(ws.study, "style.json"), StyleProfileSchema, PREP_FIRST);
  if (style.error !== null) return style;
  const mock = await readJson(path.join(mockDir, "exam.json"), RenderedExamSchema, `Run \`npm run study -- exam <course folder>\` to make mock ${n}.`);
  if (mock.error !== null) return mock;
  const rows = sheetRows(mock.data, style.data.layout);
  await writeFile(path.join(mockDir, "score-sheet.csv"), sheetCsv(rows));
  const rel = (f: string) => path.relative(ws.dir, path.join(mockDir, f)).split(path.sep).join("/");
  const pdf = await withChrome((browser) => printPdf(sheetHtml(mock.data, rows), browser));
  if (pdf.error !== null) return err(`mock ${n}: score-sheet.pdf could not be made: ${pdf.error}. The CSV (${rel("score-sheet.csv")}) was written.`, pdf.status);
  // Temp file then rename, so the app never serves a half-written PDF.
  const target = path.join(mockDir, "score-sheet.pdf");
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, pdf.data);
  await rename(tmp, target);
  io.log(`score sheet ${n}: ${rel("score-sheet.pdf")} and ${rel("score-sheet.csv")}`);
  return ok({ pdf: rel("score-sheet.pdf"), csv: rel("score-sheet.csv") });
}

const PHOTO_MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".heic": "image/heic", ".heif": "image/heif" };

/** The photos to read: each path is a file, or a folder whose pictures are taken in name order. */
async function loadPhotos(uploads: string[]): Promise<Result<InputFile[]>> {
  const files: string[] = [];
  for (const upload of uploads) {
    const info = await stat(upload).catch(() => null);
    if (info === null) return err(`${upload} does not exist. Give photo files, or one folder of photos.`, 400);
    if (!info.isDirectory()) {
      files.push(upload);
      continue;
    }
    const names = (await readdir(upload)).filter((n) => !n.startsWith(".") && path.extname(n).toLowerCase() in PHOTO_MIME).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    files.push(...names.map((n) => path.join(upload, n)));
  }
  if (files.length === 0) return err(`No photos found in ${uploads.join(", ")}. Photos must be JPEG, PNG or HEIC.`, 400);
  const photos: InputFile[] = [];
  for (const file of files) {
    const mime = PHOTO_MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    photos.push({ name: path.basename(file), mime, bytes: new Uint8Array(await readFile(file)) });
  }
  return ok(photos);
}

function logPageReport(io: StudyIo, readings: ReadingSet): void {
  const r = readings.page_report;
  io.log(`pages: ${r.expected_pages - r.missing.length} of ${r.expected_pages} found`);
  if (r.missing.length > 0) io.log(`missing pages: ${r.missing.join(", ")} (their questions score 0)`);
  if (r.duplicate.length > 0) io.log(`duplicate pages: ${r.duplicate.join(", ")} (only the first copy was read)`);
  for (const f of r.foreign) io.log(`photo ${f.upload_index + 1} was not used: ${f.reason}`);
}

type MockContext = {
  ws: Workspace;
  mockDir: string;
  style: StyleProfile;
  materials: MaterialSet;
  mock: z.infer<typeof RenderedExamSchema>;
  answers: z.infer<typeof AnswerKeySchema>;
  sources: MaterialSet["chunks"];
};

/** Everything reading and grading a mock need from the course folder. */
async function loadMockContext(courseDir: string, n: number): Promise<Result<MockContext>> {
  const ws = openWorkspace(courseDir);
  const mockDir = ws.mockDir(n);
  const fix = `Run \`npm run study -- exam <course folder>\` to make mock ${n}.`;
  const style = await readJson(path.join(ws.study, "style.json"), StyleProfileSchema, PREP_FIRST);
  if (style.error !== null) return style;
  const materials = await readJson(path.join(ws.study, "materials.json"), MaterialSetSchema, PREP_FIRST);
  if (materials.error !== null) return materials;
  const mock = await readJson(path.join(mockDir, "exam.json"), RenderedExamSchema, fix);
  if (mock.error !== null) return err(existsSync(path.join(mockDir, "exam.json")) ? mock.error : `mock ${n} does not exist. ${fix}`, mock.status);
  const answers = await readJson(path.join(mockDir, "key.json"), AnswerKeySchema, fix);
  if (answers.error !== null) return answers;
  const sources = await mockSources(ws, mockDir, fix);
  if (sources.error !== null) return sources;
  return ok({ ws, mockDir, style: style.data, materials: materials.data, mock: mock.data, answers: answers.data, sources: sources.data });
}

const readingsFile = (n: number) => `mock-${n}/readings.json`;

/** Reads the photos with the model and writes readings.json. Logs the read step, and the page report only when it refuses. */
async function readPhotos(c: MockContext, n: number, uploads: string[], io: StudyIo): Promise<Result<{ readings: ReadingSet; pages: (InputFile | undefined)[] }>> {
  const photos = await loadPhotos(uploads);
  if (photos.error !== null) return photos;
  const read = await step(io, "read photos", () => readSubmissionWithPages(c.mock, photos.data, io.deps, c.style.layout));
  if (read.error !== null) return read;
  const { readings, pages } = read.data;
  if (readings.page_report.missing.length === readings.page_report.expected_pages) {
    logPageReport(io, readings);
    return err(`None of the ${photos.data.length} photo${photos.data.length === 1 ? "" : "s"} could be matched to a page of mock ${n}. Check they are photos of that mock's printed pages (the page code in the corner must be in the picture).`, 422);
  }
  await writeGenerated(c.ws, readingsFile(n), pretty(readings));
  return ok({ readings, pages });
}

/** The photos normalized as page images for the grader, for free. Nothing when none are given; a failure is logged, not fatal. */
async function gradingPages(c: MockContext, uploads: string[], io: StudyIo): Promise<(InputFile | undefined)[]> {
  if (uploads.length === 0) return [];
  const photos = await loadPhotos(uploads);
  const placed = photos.error === null ? await pageImages(c.mock, photos.data) : photos;
  if (placed.error === null) return placed.data;
  io.log(`the photos could not be shown to the grader: ${placed.error}`);
  return [];
}

type Timing = { time_used_minutes: number | null; minutes_late: number };

/** Grades the readings, then writes grade.json, report.html and key.pdf. */
async function gradeReadings(courseDir: string, n: number, c: MockContext, readings: ReadingSet, pages: (InputFile | undefined)[], timing: Timing, io: StudyIo): Promise<Result<{ total: number; max: number; report: string }>> {
  const graded = await step(io, "grade", () => gradeAttempt({ attempt_id: `mock-${n}`, exam: c.mock, key: c.answers, readings, pages, ...timing }, io.deps));
  if (graded.error !== null) return err(`mock ${n}: ${graded.error}. Rerun the same command; answers already paid for are cached.`, graded.status);
  await writeGenerated(c.ws, `mock-${n}/grade.json`, pretty(graded.data));
  await writeFile(path.join(c.mockDir, "report.html"), reportHtml({ exam: c.mock, key: c.answers, readings, report: graded.data, materials: c.materials, sources: c.sources, layout: c.style.layout }));
  const madeKey = await key(courseDir, n, io);
  if (madeKey.error !== null) return madeKey;

  const report = path.relative(c.ws.dir, path.join(c.mockDir, "report.html")).split(path.sep).join("/");
  io.log(`mock ${n}: ${formatPoints(graded.data.total_points)} / ${formatPoints(graded.data.max_points)} points → ${report}`);
  return ok({ total: graded.data.total_points, max: graded.data.max_points, report });
}

/** Reads the photos of a mock with the model (costs money) and writes study/mock-<n>/readings.json. Nothing is graded. */
export async function readMock(courseDir: string, n: number, uploads: string[], io: StudyIo): Promise<Result<{ readings: ReadingSet; page_report: ReadingSet["page_report"] }>> {
  const c = await loadMockContext(courseDir, n);
  if (c.error !== null) return c;
  const read = await readPhotos(c.data, n, uploads, io);
  if (read.error !== null) return read;
  logPageReport(io, read.data.readings);
  return ok({ readings: read.data.readings, page_report: read.data.readings.page_report });
}

/** Grades a mock from its readings.json (read or confirmed). The photos, when given, are only shown to the grader. Writes grade.json, report.html and key.pdf. */
export async function gradeMock(courseDir: string, n: number, uploads: string[], io: StudyIo, timing: Timing = { time_used_minutes: null, minutes_late: 0 }): Promise<Result<{ total: number; max: number; report: string }>> {
  const c = await loadMockContext(courseDir, n);
  if (c.error !== null) return c;
  const file = path.join(c.data.ws.study, readingsFile(n));
  if (!existsSync(file)) return err(`mock ${n} has no readings yet: read the photos first.`, 422);
  const kept = await readJson(file, ReadingSetSchema, "Fix it, or delete it to read the photos again.");
  if (kept.error !== null) return kept;
  const pages = await gradingPages(c.data, uploads, io);
  logPageReport(io, kept.data);
  return gradeReadings(courseDir, n, c.data, kept.data, pages, timing, io);
}

/** Which page each photo is, and which pages are missing, duplicate or foreign. Free: page codes only, no model. */
export async function checkPages(courseDir: string, n: number, uploads: string[]): Promise<Result<{ report: PageReport; pageForUpload: (number | null)[] }>> {
  const ws = openWorkspace(courseDir);
  const fix = `Run \`npm run study -- exam <course folder>\` to make mock ${n}.`;
  const file = path.join(ws.mockDir(n), "exam.json");
  const mock = await readJson(file, RenderedExamSchema, fix);
  if (mock.error !== null) return err(existsSync(file) ? mock.error : `mock ${n} does not exist. ${fix}`, mock.status);
  const photos = await loadPhotos(uploads);
  if (photos.error !== null) return photos;
  return identifyPages(mock.data, photos.data);
}

/** Saves readings the owner has checked as study/mock-<n>/readings.json. Later grading uses them as they are, even when they equal what was read. */
export async function saveConfirmedReadings(courseDir: string, n: number, readings: unknown): Promise<Result<{ file: string }>> {
  const ws = openWorkspace(courseDir);
  const file = path.join(ws.mockDir(n), "exam.json");
  const mock = await readJson(file, RenderedExamSchema, `Run \`npm run study -- exam <course folder>\` to make mock ${n}.`);
  if (mock.error !== null) return err(existsSync(file) ? mock.error : `mock ${n} does not exist.`, mock.status);
  const parsed = ReadingSetSchema.safeParse(readings);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return err(`The readings are not valid: ${issue ? `${issue.path.join(".") || "(top level)"}: ${issue.message}` : "unreadable"}`, 422);
  }
  if (parsed.data.exam_id !== mock.data.id) return err(`These readings are for exam ${parsed.data.exam_id}, not mock ${n} (${mock.data.id}).`, 422);
  await writeConfirmed(ws, readingsFile(n), pretty(parsed.data));
  return ok({ file: `study/${readingsFile(n)}` });
}

/**
 * Grades a mock from photos of the filled pages. Writes study/mock-<n>/readings.json, grade.json, report.html and key.pdf.
 * A readings.json you edited is graded as it is and the photos are not read again.
 */
export async function grade(courseDir: string, n: number, uploads: string[], io: StudyIo): Promise<Result<{ total: number; max: number; report: string }>> {
  const c = await loadMockContext(courseDir, n);
  if (c.error !== null) return c;
  let readings: ReadingSet;
  let pages: (InputFile | undefined)[];
  if (await isOwnerEdited(c.data.ws, readingsFile(n))) {
    const kept = await readJson(path.join(c.data.ws.study, readingsFile(n)), ReadingSetSchema, `Fix it, or delete it to read the photos again.`);
    if (kept.error !== null) return kept;
    io.log(`using your edited study/${readingsFile(n)}; the photos are not read again (delete it to read them again)`);
    readings = kept.data;
    pages = await gradingPages(c.data, uploads, io);
  } else {
    const read = await readPhotos(c.data, n, uploads, io);
    if (read.error !== null) return read;
    ({ readings, pages } = read.data);
  }
  logPageReport(io, readings);
  return gradeReadings(courseDir, n, c.data, readings, pages, { time_used_minutes: null, minutes_late: 0 }, io);
}
