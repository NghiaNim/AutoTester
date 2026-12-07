import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLearnStore } from "@/lib/learn/store";
import type { JobState, LearnStore } from "@/lib/learn/store";
import type { LlmClient } from "@/lib/openrouter/client";
import type { PipelineDeps } from "@/lib/pipeline/types";
import { renderMarkdownForWeb } from "@/lib/render/markdown";
import { libraryState, organize, organizeSoon, quizState, startQuiz } from "@/lib/services/learn";
import { ok } from "@/lib/utils/result";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { DECK_SLIDES, PPTX_MIME, makePptx, quizLlm, tempDir, twoTopicMap } from "./helpers/learn";

let cleanup: () => Promise<void>;
let store: LearnStore;

beforeEach(async () => {
  const dir = await tempDir("mts-learn-jobs-");
  cleanup = dir.cleanup;
  store = openLearnStore(path.join(dir.root, "learn"));
});
afterEach(async () => cleanup());

const deck = async (name: string) => store.addMaterial({ name, mime: PPTX_MIME, bytes: await makePptx(DECK_SLIDES) });

/** A store whose organize statuses are recorded in order. */
function recording(base: LearnStore): { store: LearnStore; states: JobState[] } {
  const states: JobState[] = [];
  return {
    states,
    store: {
      ...base,
      setOrganize: async (s) => {
        states.push(s.state);
        return base.setOrganize(s);
      },
    },
  };
}

/** Holds every model call until `open()`. */
function gated(llm: LlmClient) {
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const client: LlmClient = {
    spend: () => llm.spend(),
    async structured(request) {
      await gate;
      return llm.structured(request);
    },
  };
  return { client, open: () => open() };
}

describe("organize", () => {
  it("turns a throw while reading the files into a failed status, never a rejection", async () => {
    await deck("deck.pptx");
    const broken: LearnStore = { ...store, inputs: async () => Promise.reject(new Error("ENOENT: the file vanished")) };
    const result = await organize(broken, fakeDeps(fakeLlm({ topic_map: twoTopicMap })));
    expect(result).toMatchObject({ data: null });
    expect(result.error).toMatch(/vanished/);
    expect((await store.library()).organize).toMatchObject({ state: "failed" });
  });
});

describe("organizeSoon", () => {
  it("folds a change made while organizing into one rerun, with fresh deps, and never reports ready in between", async () => {
    await deck("one.pptx");
    const first = gated(fakeLlm({ topic_map: twoTopicMap }));
    const made: PipelineDeps[] = [];
    let calls = 0;
    const makeDeps = () => {
      calls += 1;
      const deps = fakeDeps(calls === 1 ? first.client : fakeLlm({ topic_map: twoTopicMap }));
      made.push(deps);
      return ok(deps);
    };
    const rec = recording(store);
    const run1 = organizeSoon(rec.store, makeDeps);
    await deck("two.pptx");
    const run2 = organizeSoon(rec.store, makeDeps);
    const run3 = organizeSoon(rec.store, makeDeps);
    first.open();
    await Promise.all([run1, run2, run3]);

    expect(calls).toBe(2);
    expect(made[0]).not.toBe(made[1]);
    expect(rec.states.filter((s) => s === "ready")).toHaveLength(1);
    expect(rec.states.at(-1)).toBe("ready");
    const files = new Set((await store.materialSet())!.chunks.map((c) => (c.source.kind === "file" ? c.source.file : "")));
    expect(files).toEqual(new Set(["one.pptx", "two.pptx"]));
  });

  it("still reruns after a run that threw", async () => {
    await deck("one.pptx");
    let fail = true;
    const flaky: LearnStore = {
      ...store,
      inputs: async () => {
        if (fail) {
          fail = false;
          await new Promise((r) => setTimeout(r, 20));
          throw new Error("ENOENT");
        }
        return store.inputs();
      },
    };
    const makeDeps = () => ok(fakeDeps(fakeLlm({ topic_map: twoTopicMap })));
    const run1 = organizeSoon(flaky, makeDeps);
    const run2 = organizeSoon(flaky, makeDeps);
    await expect(Promise.all([run1, run2])).resolves.toBeDefined();
    expect((await store.library()).organize.state).toBe("ready");
    expect(await store.materialSet()).not.toBeNull();
  });
});

describe("interrupted jobs", () => {
  it("shows a running organize or quiz with no job behind it as failed and interrupted", async () => {
    await store.setOrganize({ state: "running", error: null });
    const quiz = await store.createQuiz({ title: "Quiz: x", chunk_ids: ["a"], size: 5, version: 1 });
    const lib = await libraryState(store);
    expect(lib.organize).toMatchObject({ state: "failed" });
    expect(lib.organize.error).toMatch(/interrupted/);
    const state = await quizState(store, quiz.id);
    expect(state.data!.meta.status).toMatchObject({ state: "failed" });
    expect(state.data!.meta.status.error).toMatch(/interrupted/);
  });
});

describe("startQuiz", () => {
  it("gives two quizzes started at once on the same slides different versions", async () => {
    await deck("deck.pptx");
    await organize(store, fakeDeps(fakeLlm({ topic_map: twoTopicMap })));
    const ids = (await store.materialSet())!.chunks.map((c) => c.id);
    const { llm } = quizLlm();
    const [a, b] = await Promise.all([startQuiz(store, { chunk_ids: ids, size: 5 }, fakeDeps(llm)), startQuiz(store, { chunk_ids: ids, size: 5 }, fakeDeps(llm))]);
    await Promise.all([a.data!.done, b.data!.done]);
    const versions = (await store.library()).quizzes.map((q) => q.version).sort();
    expect(versions).toEqual([1, 2]);
  });
});

describe("store names", () => {
  it("never reuses the name of a deleted material, so old quizzes cannot point at a new file's slides", async () => {
    const first = await deck("deck.pptx");
    await store.removeMaterial(first.id);
    const second = await deck("deck.pptx");
    expect(second.name).toBe("deck (2).pptx");
  });
});

describe("renderMarkdownForWeb", () => {
  it("shows links as their text, escapes raw HTML and keeps math", () => {
    const html = renderMarkdownForWeb("See [the notes](javascript:alert(1)) and <script>alert(2)</script> <img src=x onerror=alert(3)> with $x^2$.");
    expect(html).toContain("the notes");
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toContain("javascript:");
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain("katex");
  });
});
