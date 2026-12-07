import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QuizView } from "@/lib/learn/quiz";
import type { QuizAnswers } from "@/lib/learn/quiz";
import { openLearnStore } from "@/lib/learn/store";
import type { LearnStore } from "@/lib/learn/store";
import type { LlmClient } from "@/lib/openrouter/client";
import { organize, quizState, startQuiz, submitQuiz } from "@/lib/services/learn";
import { MaterialSetSchema } from "@/lib/schemas";
import type { MaterialSet } from "@/lib/schemas";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { DECK_SLIDES, PPTX_MIME, SENTINEL_MISTAKE, SENTINEL_REFSOL, SENTINEL_RUBRIC, makePptx, quizLlm, tempDir, userTextOf } from "./helpers/learn";
import type { QuizControl } from "./helpers/learn";

/** Holds every model call until `open()` is called. */
function gated(llm: LlmClient) {
  let open: () => void = () => {};
  let gate = Promise.resolve();
  const client: LlmClient = {
    spend: () => llm.spend(),
    async structured(request) {
      await gate;
      return llm.structured(request);
    },
  };
  return {
    client,
    close: () => {
      gate = new Promise<void>((resolve) => (open = resolve));
    },
    open: () => open(),
  };
}

/** Correct answers for a quiz view: each choice question's recorded target, a sentence for open questions. */
function rightAnswers(view: QuizView, control: QuizControl): QuizAnswers {
  const answers: QuizAnswers = {};
  for (const q of view.questions) {
    if (q.options) {
      const hit = [...control.targets.entries()].find(([prompt]) => q.prompt_html.includes(prompt.replace(/\?$/, "")));
      answers[String(q.number)] = hit![1];
    } else answers[String(q.number)] = "Each step keeps the root inside the bracket.";
  }
  return answers;
}

const SENTINELS = [SENTINEL_REFSOL, SENTINEL_RUBRIC, SENTINEL_MISTAKE];

let cleanup: () => Promise<void>;
let store: LearnStore;

beforeEach(async () => {
  const dir = await tempDir("mts-learn-service-");
  cleanup = dir.cleanup;
  store = openLearnStore(path.join(dir.root, "learn"));
});
afterEach(async () => cleanup());

async function addDeck(name = "deck.pptx") {
  return store.addMaterial({ name, mime: PPTX_MIME, bytes: await makePptx(DECK_SLIDES) });
}

async function organized(): Promise<{ set: MaterialSet; llm: ReturnType<typeof quizLlm>["llm"]; control: QuizControl }> {
  await addDeck();
  const { llm, control } = quizLlm();
  const result = await organize(store, fakeDeps(llm));
  expect(result.error).toBeNull();
  return { set: MaterialSetSchema.parse(result.data), llm, control };
}

describe("organize", () => {
  it("organizes the materials into units and topics and saves the set", async () => {
    const { set } = await organized();
    expect(set.chunks).toHaveLength(6);
    expect(set.chunks[0]!.source).toEqual({ kind: "file", file: "deck.pptx", page: null, slide: 1 });
    expect(set.topics.map((t) => [t.name, t.unit, t.chunk_ids.length])).toEqual([
      ["Alpha topic", "Unit One", 3],
      ["Beta topic", "Unit Two", 3],
    ]);
    expect(await store.materialSet()).toEqual(set);
    expect((await store.library()).organize).toMatchObject({ state: "ready", error: null });
  });

  it("with no materials, clears the set and goes idle without a model call", async () => {
    const { set } = await organized();
    expect(set).not.toBeNull();
    const [material] = (await store.library()).materials;
    await store.removeMaterial(material!.id);
    const llm = fakeLlm({});
    const result = await organize(store, fakeDeps(llm));
    expect(result).toEqual({ data: null, error: null });
    expect(await store.materialSet()).toBeNull();
    expect((await store.library()).organize).toMatchObject({ state: "idle", error: null });
    expect(llm.requests).toHaveLength(0);
  });

  it("records a failure with its error and keeps the earlier set", async () => {
    const { set } = await organized();
    await addDeck("second.pptx");
    const result = await organize(store, fakeDeps(fakeLlm({ topic_map: new Error("model down") })));
    expect(result.error).toContain("model down");
    const { organize: status } = await store.library();
    expect(status.state).toBe("failed");
    expect(status.error).toContain("model down");
    expect(await store.materialSet()).toEqual(set);
  });
});

describe("quizzes", () => {
  it("refuses to start a quiz before the materials are organized", async () => {
    await addDeck();
    const result = await startQuiz(store, { chunk_ids: ["x"], size: 5 }, fakeDeps(fakeLlm({})));
    expect(result).toMatchObject({ data: null, status: 409 });
    expect((await store.library()).quizzes).toEqual([]);
  });

  it("returns plan errors right away and creates no quiz", async () => {
    const { set, llm } = await organized();
    const ids = set.chunks.map((c) => c.id);
    expect(await startQuiz(store, { chunk_ids: ids, size: 7 }, fakeDeps(llm))).toMatchObject({ data: null, status: 400 });
    expect(await startQuiz(store, { chunk_ids: [], size: 5 }, fakeDeps(llm))).toMatchObject({ data: null, status: 400 });
    expect(await startQuiz(store, { chunk_ids: ["nope"], size: 5 }, fakeDeps(llm))).toMatchObject({ data: null, status: 400 });
    expect(await startQuiz(store, { chunk_ids: [ids[0]!], size: 5 }, fakeDeps(llm))).toMatchObject({ data: null, status: 422 });
    expect((await store.library()).quizzes).toEqual([]);
    expect(llm.requests.filter((r) => r.schema_name === "written_question")).toHaveLength(0);
  });

  it("writes a quiz in the background, shows it without the key, grades a submission and versions the next quiz", async () => {
    const { set, llm, control } = await organized();
    const ids = set.chunks.map((c) => c.id);
    const gate = gated(llm);
    const deps = fakeDeps(gate.client);

    gate.close();
    const started = await startQuiz(store, { chunk_ids: ids, size: 5 }, deps);
    expect(started.error).toBeNull();
    const { id, done } = started.data!;
    expect(id).toBe("q1");

    const running = await quizState(store, id);
    expect(running.error).toBeNull();
    expect(running.data!.meta).toMatchObject({ id: "q1", title: "Quiz: Alpha topic, Beta topic", chunk_ids: ids, size: 5, version: 1 });
    expect(running.data!.meta.status.state).toBe("running");
    expect(running.data!.quiz).toBeNull();
    expect(running.data!.result).toBeNull();
    expect(await submitQuiz(store, id, {}, deps)).toMatchObject({ data: null, status: 409 });

    gate.open();
    await done;
    const ready = await quizState(store, id);
    expect(ready.error).toBeNull();
    expect(ready.data!.meta.status).toMatchObject({ state: "ready", error: null });
    expect(ready.data!.result).toBeNull();
    const view = ready.data!.quiz!;
    expect(view.questions.map((q) => q.type)).toEqual(["multiple_choice", "multiple_choice", "true_false", "multiple_choice", "short_answer"]);
    expect(view.total_points).toBe(6);
    expect(view.questions.every((q) => q.sources.length > 0 && q.sources.every((s) => ids.includes(s.chunk_id)))).toBe(true);
    const before = JSON.stringify(ready.data);
    for (const sentinel of SENTINELS) expect(before).not.toContain(sentinel);
    expect(await store.quizKey(id)).not.toBeNull();

    expect(await submitQuiz(store, id, { "1": "Z" }, deps)).toMatchObject({ data: null, status: 400 });
    expect(await store.attempts(id)).toEqual([]);

    const submitted = await submitQuiz(store, id, rightAnswers(view, control), deps);
    expect(submitted.error).toBeNull();
    const result = submitted.data!;
    expect(result).toMatchObject({ total_points: 6, max_points: 6 });
    expect(result.questions.every((q) => q.correct)).toBe(true);
    expect(result.questions[0]!.correct_answer).toMatch(/^[A-D]\. /);
    expect(result.questions[4]!.solution_html).toContain(SENTINEL_REFSOL);
    expect(llm.requests.filter((r) => r.schema_name === "open_grade")).toHaveLength(1);

    const attempts = await store.attempts(id);
    expect(attempts.map((a) => a.number)).toEqual([1]);
    expect(attempts[0]!.report.total_points).toBe(6);
    const after = await quizState(store, id);
    expect(after.data!.result).toEqual(result);
    expect(JSON.stringify(after.data!.result)).toContain(SENTINEL_REFSOL);

    // A second quiz on the same slides, listed in another order, is version 2 and avoids the first quiz's questions.
    const firstStems = (await store.quizExam(id))!.questions.map((q) => q.prompt_md);
    const from = llm.requests.length;
    const second = await startQuiz(store, { chunk_ids: [...ids].reverse(), size: 5 }, deps);
    expect(second.error).toBeNull();
    expect(second.data!.id).toBe("q2");
    await second.data!.done;
    const state2 = await quizState(store, "q2");
    expect(state2.data!.meta.version).toBe(2);
    expect(state2.data!.meta.status.state).toBe("ready");
    const writes = llm.requests.slice(from).filter((r) => r.schema_name === "written_question");
    expect(writes.length).toBeGreaterThanOrEqual(5);
    for (const request of writes) {
      const text = userTextOf(request);
      expect(text).toContain("Texts to avoid");
      for (const stem of firstStems) expect(text).toContain(stem);
    }
    const secondStems = (await store.quizExam("q2"))!.questions.map((q) => q.prompt_md);
    expect(secondStems.some((s) => firstStems.includes(s))).toBe(false);
    expect((await store.library()).quizzes.map((q) => [q.id, q.version])).toEqual([["q1", 1], ["q2", 2]]);
  });

  it("marks a quiz failed with the error when writing fails", async () => {
    const { set, llm, control } = await organized();
    control.failWriter = true;
    const started = await startQuiz(store, { chunk_ids: set.chunks.map((c) => c.id), size: 5 }, fakeDeps(llm));
    expect(started.error).toBeNull();
    await started.data!.done;
    const state = await quizState(store, started.data!.id);
    expect(state.data!.meta.status.state).toBe("failed");
    expect(state.data!.meta.status.error).toContain("writer is down");
    expect(state.data!.quiz).toBeNull();
    expect(await submitQuiz(store, started.data!.id, {}, fakeDeps(llm))).toMatchObject({ status: 409 });
  });

  it("answers 404 for an unknown quiz", async () => {
    await organized();
    expect(await quizState(store, "q42")).toMatchObject({ data: null, status: 404 });
    expect(await submitQuiz(store, "q42", {}, fakeDeps(fakeLlm({})))).toMatchObject({ data: null, status: 404 });
  });
});
