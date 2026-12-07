// Stages are imported one by one: the pipeline index also loads the print renderer, which the web bundle cannot load.
import { ingestMaterials } from "@/lib/pipeline/ingest-materials";
import type { PipelineDeps } from "@/lib/pipeline/types";
import { avoidFromQuestion } from "@/lib/pipeline/write-exam";
import type { AvoidText } from "@/lib/pipeline/write-exam";
import { libraryOutline } from "@/lib/learn/outline";
import type { Outline } from "@/lib/learn/outline";
import { gradeQuiz, planQuiz, quizView, resultView, writeQuiz } from "@/lib/learn/quiz";
import type { QuizAnswers, QuizView, ResultView } from "@/lib/learn/quiz";
import type { Library, LearnStore, QuizMeta } from "@/lib/learn/store";
import type { MaterialSet } from "@/lib/schemas";
import { Result, err, ok } from "@/lib/utils/result";

const INTERRUPTED = "This was interrupted before it finished (the app stopped). Try again.";
const NO_SET: MaterialSet = { schema_version: 1, id: "none", chunks: [], topics: [], topic_list_only: false };

type Jobs = {
  /** Jobs running in this process, by library folder and job ("organize" or a quiz id). A "running" status with no job here was interrupted. */
  running: Set<string>;
  /** Library folder → whether a change arrived while organizing, so one more run is due. */
  pendingAgain: Map<string, boolean>;
  /** Library folder → the organize loop now running. */
  inFlight: Map<string, Promise<void>>;
  /** Library folder → the tail of the queue of quiz starts, so two starts never take the same version. */
  starts: Map<string, Promise<unknown>>;
};
/** Kept on globalThis so a dev-server reload of this module does not forget jobs that are still running. */
const jobs: Jobs = ((globalThis as { __learnJobs?: Jobs }).__learnJobs ??= { running: new Set(), pendingAgain: new Map(), inFlight: new Map(), starts: new Map() });
const { running, pendingAgain, inFlight } = jobs;
const jobKey = (store: LearnStore, job: string) => `${store.dir}\n${job}`;

async function track<T>(store: LearnStore, job: string, run: () => Promise<T>): Promise<T> {
  running.add(jobKey(store, job));
  try {
    return await run();
  } finally {
    running.delete(jobKey(store, job));
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Reads every material and organizes it into units and topics. With no materials left, the library is empty again. */
export async function organize(store: LearnStore, deps: PipelineDeps, opts: { more?: () => boolean } = {}): Promise<Result<MaterialSet | null>> {
  return track(store, "organize", async () => {
    // With another run due (`more`), the status stays "running", so the browser keeps waiting for it.
    const settled = (state: "idle" | "ready") => (opts.more?.() ? "running" : state);
    try {
      const inputs = await store.inputs();
      if (inputs.length === 0) {
        await store.saveMaterialSet(null);
        await store.setOrganize({ state: settled("idle"), error: null });
        return ok(null);
      }
      await store.setOrganize({ state: "running", error: null });
      const result = await ingestMaterials(inputs.map((file) => ({ kind: "file" as const, file })), deps);
      if (result.error !== null) {
        await store.setOrganize({ state: opts.more?.() ? "running" : "failed", error: result.error });
        return result;
      }
      await store.saveMaterialSet(result.data);
      await store.setOrganize({ state: settled("ready"), error: null });
      return ok(result.data);
    } catch (e) {
      const why = `Organizing failed: ${message(e)}`;
      await store.setOrganize({ state: opts.more?.() ? "running" : "failed", error: why }).catch(() => undefined);
      return err(why, 500);
    }
  });
}

/**
 * Organizes in the background after an upload or delete. A request that arrives while one runs is folded into a
 * single rerun when it ends, so the last state of the library is always the one organized.
 */
export function organizeSoon(store: LearnStore, makeDeps: () => Result<PipelineDeps>): Promise<void> {
  const k = store.dir;
  const current = inFlight.get(k);
  if (current) {
    pendingAgain.set(k, true);
    return current;
  }
  const loop = (async () => {
    do {
      pendingAgain.set(k, false);
      // Each run gets its own client, so its spend cap covers one run, not every rerun.
      const deps = makeDeps();
      if (deps.error !== null) {
        await store.setOrganize({ state: "failed", error: deps.error }).catch(() => undefined);
        continue;
      }
      await organize(store, deps.data, { more: () => pendingAgain.get(k) === true });
    } while (pendingAgain.get(k));
  })().finally(() => inFlight.delete(k));
  inFlight.set(k, loop);
  return loop;
}

export type LibraryState = Library & { outline: Outline | null };

/** The library for the browser, with "running" jobs that no longer run shown as interrupted. */
export async function libraryState(store: LearnStore): Promise<LibraryState> {
  const lib = await store.library();
  if (lib.organize.state === "running" && !running.has(jobKey(store, "organize")) && !inFlight.has(store.dir)) {
    await store.setOrganize({ state: "failed", error: INTERRUPTED });
  }
  for (const quiz of lib.quizzes) {
    if (quiz.status.state === "running" && !running.has(jobKey(store, quiz.id))) await store.setQuizStatus(quiz.id, { state: "failed", error: INTERRUPTED });
  }
  const fresh = await store.library();
  const set = await store.materialSet();
  return { ...fresh, outline: set ? libraryOutline(set) : null };
}

const sameChunks = (a: string[], b: string[]) => [...new Set(a)].sort().join("\n") === [...new Set(b)].sort().join("\n");

/**
 * Plans a quiz on the chosen slides at once (so a bad choice is answered right away), then writes and verifies it in
 * the background. `done` settles when the quiz is ready or has failed.
 */
export function startQuiz(store: LearnStore, req: { chunk_ids: string[]; size: number }, deps: PipelineDeps): Promise<Result<{ id: string; done: Promise<void> }>> {
  // Starts are queued per library up to the quiz's creation, so each one counts the quizzes before it.
  const prev = jobs.starts.get(store.dir) ?? Promise.resolve();
  const next = prev.then(() => planAndStart(store, req, deps));
  jobs.starts.set(store.dir, next.catch(() => undefined));
  return next;
}

async function planAndStart(store: LearnStore, req: { chunk_ids: string[]; size: number }, deps: PipelineDeps): Promise<Result<{ id: string; done: Promise<void> }>> {
  const set = await store.materialSet();
  if (!set) return err("Upload materials and wait for them to be organized before making a quiz", 409);
  const lib = await store.library();
  const version = 1 + lib.quizzes.filter((q) => sameChunks(q.chunk_ids, req.chunk_ids)).length;
  const planned = planQuiz(set, req.chunk_ids, { size: req.size, version });
  if (planned.error !== null) return planned;

  const avoid: AvoidText[] = [];
  for (const earlier of lib.quizzes) {
    const exam = await store.quizExam(earlier.id);
    if (exam) avoid.push(...exam.questions.map((q) => avoidFromQuestion(q)));
  }
  const title = `Quiz: ${planned.data.materials.topics.map((t) => t.name).join(", ")}`;
  const meta = await store.createQuiz({ title, chunk_ids: [...new Set(req.chunk_ids)], size: req.size, version });

  running.add(jobKey(store, meta.id));
  const done = (async () => {
    try {
      const written = await writeQuiz(planned.data, avoid, deps);
      if (written.error !== null) {
        await store.setQuizStatus(meta.id, { state: "failed", error: written.error });
        return;
      }
      await store.saveQuiz(meta.id, written.data.exam, written.data.key);
      await store.setQuizStatus(meta.id, { state: "ready", error: null });
    } catch (e) {
      await store.setQuizStatus(meta.id, { state: "failed", error: `Writing the quiz failed: ${message(e)}` });
    } finally {
      running.delete(jobKey(store, meta.id));
    }
  })();
  return ok({ id: meta.id, done });
}

async function findQuiz(store: LearnStore, id: string): Promise<QuizMeta | null> {
  return (await store.library()).quizzes.find((q) => q.id === id) ?? null;
}

/** A quiz for the browser: its status, the questions once ready, and the latest result once submitted. No key before that. */
export async function quizState(store: LearnStore, id: string): Promise<Result<{ meta: QuizMeta; quiz: QuizView | null; result: ResultView | null }>> {
  let meta = await findQuiz(store, id);
  if (!meta) return err(`There is no quiz ${id}`, 404);
  if (meta.status.state === "running" && !running.has(jobKey(store, id))) {
    await store.setQuizStatus(id, { state: "failed", error: INTERRUPTED });
    meta = (await findQuiz(store, id))!;
  }
  const exam = meta.status.state === "ready" ? await store.quizExam(id) : null;
  if (!exam) return ok({ meta, quiz: null, result: null });
  const set = (await store.materialSet()) ?? NO_SET;
  const latest = (await store.attempts(id)).at(-1);
  let result: ResultView | null = null;
  if (latest) {
    const key = await store.quizKey(id);
    if (key) result = resultView(exam, key, latest.answers, latest.report, set);
  }
  return ok({ meta, quiz: quizView(exam, set), result });
}

/** Grades a submitted quiz, keeps the attempt and returns the result with the answers and explanations. */
export async function submitQuiz(store: LearnStore, id: string, answers: QuizAnswers, deps: PipelineDeps): Promise<Result<ResultView>> {
  const meta = await findQuiz(store, id);
  if (!meta) return err(`There is no quiz ${id}`, 404);
  if (meta.status.state !== "ready") return err("This quiz is not ready yet", 409);
  const [exam, key] = await Promise.all([store.quizExam(id), store.quizKey(id)]);
  if (!exam || !key) return err("This quiz's files are missing; make a new quiz", 409);
  const attemptNumber = (await store.attempts(id)).length + 1;
  const report = await gradeQuiz(exam, key, answers, deps, `${id}-attempt-${attemptNumber}`);
  if (report.error !== null) return report;
  await store.addAttempt(id, { answers, report: report.data });
  return ok(resultView(exam, key, answers, report.data, (await store.materialSet()) ?? NO_SET));
}
