import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { InputFile } from "@/lib/pipeline/types";
import { AnswerKeySchema, ExamSchema, MaterialSetSchema } from "@/lib/schemas";
import type { AnswerKey, Exam, GradeReport, MaterialSet } from "@/lib/schemas";
import type { QuizAnswers } from "./quiz";

export type JobState = "idle" | "running" | "ready" | "failed";
export type JobStatus = { state: JobState; error: string | null; updated_at: string };
export type Material = { id: string; name: string; mime: string; size: number; added_at: string };
export type QuizMeta = { id: string; title: string; chunk_ids: string[]; size: number; version: number; created_at: string; status: JobStatus };
export type Library = { materials: Material[]; organize: JobStatus; quizzes: QuizMeta[] };
export type QuizAttempt = { number: number; answers: QuizAnswers; report: GradeReport; submitted_at: string };

export type LearnStore = {
  dir: string;
  library(): Promise<Library>;
  addMaterial(file: { name: string; mime: string; bytes: Uint8Array }): Promise<Material>;
  removeMaterial(id: string): Promise<boolean>;
  materialFile(id: string): Promise<{ material: Material; bytes: Uint8Array } | null>;
  inputs(): Promise<InputFile[]>;
  setOrganize(status: { state: JobState; error: string | null }): Promise<void>;
  materialSet(): Promise<MaterialSet | null>;
  saveMaterialSet(set: MaterialSet | null): Promise<void>;
  createQuiz(meta: { title: string; chunk_ids: string[]; size: number; version: number }): Promise<QuizMeta>;
  setQuizStatus(id: string, status: { state: JobState; error: string | null }): Promise<void>;
  saveQuiz(id: string, exam: Exam, key: AnswerKey): Promise<void>;
  quizExam(id: string): Promise<Exam | null>;
  quizKey(id: string): Promise<AnswerKey | null>;
  addAttempt(id: string, attempt: { answers: QuizAnswers; report: GradeReport }): Promise<QuizAttempt>;
  attempts(id: string): Promise<QuizAttempt[]>;
};

/** One queue per library folder, shared by every store opened on it in this process. */
const queues: Map<string, Promise<unknown>> = ((globalThis as { __learnStoreQueues?: Map<string, Promise<unknown>> }).__learnStoreQueues ??= new Map());

/** `used_names`: every material name ever given, so a new upload never takes a deleted one's name (and its slide IDs). */
type Stored = Library & { next_material: number; next_quiz: number; used_names: string[] };

const now = () => new Date().toISOString();
const ID = /^[mq]\d+$/;

/** A file name with no folders or control characters; a name that is nothing else becomes "file". */
function cleanName(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return base === "" || base === "." || base === ".." ? "file" : base;
}

function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** The stored file's extension: the name's own when it is short and plain, else none. */
const storedExt = (name: string) => {
  const ext = path.extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : "";
};

async function readJson(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/** Writes through a temporary file, so a crash never leaves half a JSON file. */
async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, file);
}

/**
 * The learner's library on disk: uploaded files, the organized material set, quizzes with their keys kept apart, and attempts.
 * Every path is built from generated IDs; nothing a user sends becomes a path.
 */
export function openLearnStore(dir: string): LearnStore {
  const root = path.resolve(dir);
  const libraryFile = path.join(root, "library.json");
  const setFile = path.join(root, "material-set.json");
  const quizDir = (id: string) => {
    if (!ID.test(id)) throw new Error(`bad quiz id ${id}`);
    return path.join(root, "quizzes", id);
  };

  /** Library updates run one at a time, so concurrent requests never lose each other's changes. */
  const locked = <T>(run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(root) ?? Promise.resolve()).then(run, run);
    queues.set(root, next.catch(() => undefined));
    return next;
  };

  const load = async (): Promise<Stored> => {
    const raw = (await readJson(libraryFile)) as Partial<Stored> | null;
    return {
      materials: raw?.materials ?? [],
      organize: raw?.organize ?? { state: "idle", error: null, updated_at: now() },
      quizzes: raw?.quizzes ?? [],
      next_material: raw?.next_material ?? 1,
      next_quiz: raw?.next_quiz ?? 1,
      used_names: raw?.used_names ?? (raw?.materials ?? []).map((m) => m.name.toLowerCase()),
    };
  };
  const update = <T>(change: (lib: Stored) => T | Promise<T>): Promise<T> =>
    locked(async () => {
      const lib = await load();
      const out = await change(lib);
      await writeJson(libraryFile, lib);
      return out;
    });
  const fileOf = (m: Material) => path.join(root, "files", `${m.id}${storedExt(m.name)}`);
  const publicView = (lib: Stored): Library => ({ materials: lib.materials, organize: lib.organize, quizzes: lib.quizzes });

  const store: LearnStore = {
    dir: root,
    library: () => locked(async () => publicView(await load())),

    addMaterial: (file) =>
      update(async (lib) => {
        const name = uniqueName(cleanName(file.name), new Set([...lib.used_names, ...lib.materials.map((m) => m.name.toLowerCase())]));
        lib.used_names.push(name.toLowerCase());
        const material: Material = { id: `m${lib.next_material}`, name, mime: file.mime || "application/octet-stream", size: file.bytes.byteLength, added_at: now() };
        lib.next_material += 1;
        await mkdir(path.join(root, "files"), { recursive: true });
        await writeFile(fileOf(material), file.bytes);
        lib.materials.push(material);
        return material;
      }),

    removeMaterial: (id) =>
      update(async (lib) => {
        const material = lib.materials.find((m) => m.id === id);
        if (!material) return false;
        lib.materials = lib.materials.filter((m) => m.id !== id);
        await rm(fileOf(material), { force: true });
        return true;
      }),

    async materialFile(id) {
      const material = (await store.library()).materials.find((m) => m.id === id);
      if (!material) return null;
      try {
        return { material, bytes: new Uint8Array(await readFile(fileOf(material))) };
      } catch {
        return null;
      }
    },

    async inputs() {
      const lib = await store.library();
      return Promise.all(lib.materials.map(async (m) => ({ name: m.name, mime: m.mime, bytes: new Uint8Array(await readFile(fileOf(m))) })));
    },

    setOrganize: (status) =>
      update((lib) => {
        lib.organize = { ...status, updated_at: now() };
      }),

    async materialSet() {
      const raw = await readJson(setFile);
      if (raw === null) return null;
      const parsed = MaterialSetSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    },

    async saveMaterialSet(set) {
      if (set === null) await rm(setFile, { force: true });
      else await writeJson(setFile, set);
    },

    createQuiz: (meta) =>
      update((lib) => {
        const quiz: QuizMeta = { id: `q${lib.next_quiz}`, ...meta, chunk_ids: [...meta.chunk_ids], created_at: now(), status: { state: "running", error: null, updated_at: now() } };
        lib.next_quiz += 1;
        lib.quizzes.push(quiz);
        return quiz;
      }),

    setQuizStatus: (id, status) =>
      update((lib) => {
        const quiz = lib.quizzes.find((q) => q.id === id);
        if (quiz) quiz.status = { ...status, updated_at: now() };
      }),

    async saveQuiz(id, exam, key) {
      await writeJson(path.join(quizDir(id), "exam.json"), exam);
      await writeJson(path.join(quizDir(id), "key.json"), key);
    },

    async quizExam(id) {
      if (!ID.test(id)) return null;
      const parsed = ExamSchema.safeParse(await readJson(path.join(quizDir(id), "exam.json")));
      return parsed.success ? parsed.data : null;
    },

    async quizKey(id) {
      if (!ID.test(id)) return null;
      const parsed = AnswerKeySchema.safeParse(await readJson(path.join(quizDir(id), "key.json")));
      return parsed.success ? parsed.data : null;
    },

    addAttempt: (id, attempt) =>
      locked(async () => {
        const dir = path.join(quizDir(id), "attempts");
        const taken = existsSync(dir) ? (await readdir(dir)).filter((f) => /^\d+\.json$/.test(f)).length : 0;
        const saved: QuizAttempt = { number: taken + 1, answers: attempt.answers, report: attempt.report, submitted_at: now() };
        await writeJson(path.join(dir, `${saved.number}.json`), saved);
        return saved;
      }),

    async attempts(id) {
      if (!ID.test(id)) return [];
      const dir = path.join(quizDir(id), "attempts");
      if (!existsSync(dir)) return [];
      const files = (await readdir(dir)).filter((f) => /^\d+\.json$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b));
      const out: QuizAttempt[] = [];
      for (const f of files) {
        const raw = (await readJson(path.join(dir, f))) as QuizAttempt | null;
        if (raw) out.push(raw);
      }
      return out;
    },
  };
  return store;
}
