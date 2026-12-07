import { chmod, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmClient, StructuredRequest } from "@/lib/openrouter/client";
import { chromeArgs, chromePath } from "@/lib/render/chrome";
import { err, ok } from "@/lib/utils/result";
import { probeCacheDir, workerDeps } from "@/worker/deps";
import { workOnce } from "@/worker/loop";
import { runJob, type WorkerEnv } from "@/worker/run-job";
import type { JobQueue, JobRow } from "@/worker/queue";
import { safeObjectName, type CourseFiles } from "@/worker/storage";
import { fakeDeps, fakeLlm } from "./helpers/fake-llm";
import { makeCourse, studyLlm } from "./helpers/study-course";

const USER = "11111111-1111-4111-8111-111111111111";
const COURSE = "22222222-2222-4222-8222-222222222222";
const PREFIX = `${USER}/${COURSE}/`;
const WORKER = "worker-test";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Call = { fn: string; args: unknown[] };

/** An in-memory job queue that records every call; heartbeats answer `alive()`. */
function fakeQueue(opts: { spent?: number; reserve?: boolean | "user_cap" | "daily_cap" | "refused"; alive?: () => boolean; heartbeat?: () => boolean; userSpentThrows?: boolean; settle?: () => boolean } = {}) {
  const calls: Call[] = [];
  const rec = (fn: string, ...args: unknown[]) => calls.push({ fn, args });
  const queue: JobQueue = {
    async claim() {
      return null;
    },
    async heartbeat(job, worker) {
      let alive: boolean;
      try {
        alive = opts.heartbeat ? opts.heartbeat() : opts.alive ? opts.alive() : true;
      } catch (e) {
        rec("heartbeat", job, worker, "threw");
        throw e;
      }
      rec("heartbeat", job, worker, alive);
      return alive;
    },
    async appendLines(job, worker, lines, spent) {
      const alive = opts.alive ? opts.alive() : true;
      rec("appendLines", job, worker, lines, spent, alive);
      return alive;
    },
    async finish(job, worker, status, error) {
      rec("finish", job, worker, status, error);
      return true;
    },
    async userSpent(user) {
      rec("userSpent", user);
      if (opts.userSpentThrows) throw new Error("database unreachable");
      return opts.spent ?? 0;
    },
    async reserveForJob(job, worker, usd, cap, dailyCap) {
      rec("reserveForJob", job, worker, usd, cap, dailyCap);
      return opts.reserve === undefined || opts.reserve === true ? "ok" : opts.reserve === false ? "user_cap" : opts.reserve;
    },
    async settleSpend(job, worker, actual) {
      rec("settleSpend", job, worker, actual);
      return opts.settle ? opts.settle() : true;
    },
  };
  const of = (fn: string) => calls.filter((c) => c.fn === fn);
  const lines = () => of("appendLines").flatMap((c) => c.args[2] as string[]);
  return { queue, calls, of, lines };
}

/** An in-memory bucket holding objects by full name; records uploads. */
function fakeFiles(objects: Record<string, Uint8Array | string>) {
  const store = new Map(Object.entries(objects).map(([k, v]) => [k, typeof v === "string" ? new TextEncoder().encode(v) : v]));
  const uploads: string[] = [];
  const removed: string[] = [];
  const files: CourseFiles = {
    async list(prefix) {
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    },
    async download(name) {
      const bytes = store.get(name);
      if (!bytes) throw new Error(`no object ${name}`);
      return bytes;
    },
    async upload(name, bytes) {
      uploads.push(name);
      store.set(name, bytes);
    },
    async remove(name) {
      removed.push(name);
      store.delete(name);
    },
  };
  return { files, store, uploads, removed };
}

const job = (kind: JobRow["kind"], input: unknown = {}, extra: Partial<JobRow> = {}): JobRow => ({
  id: "33333333-3333-4333-8333-333333333333",
  user_id: USER,
  course_id: COURSE,
  kind,
  input,
  cap_usd: null,
  attempts: 1,
  ...extra,
});

function env(queue: JobQueue, files: CourseFiles, llm: LlmClient, extra: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    queue,
    files,
    worker: WORKER,
    userCapUsd: 5,
    jobCapUsd: 2,
    heartbeatMs: 30_000,
    flushMs: 10,
    makeDeps: () => ok(fakeDeps(llm)),
    ...extra,
  };
}

/** A course folder's files as bucket objects under the test prefix. */
async function courseObjects(): Promise<Record<string, Uint8Array>> {
  const made = await makeCourse();
  cleanups.push(made.cleanup);
  const out: Record<string, Uint8Array> = {};
  for (const name of await readdir(made.dir)) out[PREFIX + name] = new Uint8Array(await readFile(path.join(made.dir, name)));
  return out;
}

const request: StructuredRequest<Record<string, never>> = {
  role: "write",
  model: "m",
  temperature: 0,
  system: "s",
  user: [],
  schema: z.object({}),
  schema_name: "ping",
  prompt_version: "1",
};

describe("safeObjectName", () => {
  it("object names with .. are refused", () => {
    for (const bad of ["../x.pdf", "study/../../x", "study/..", "/abs.pdf", "a\\b.pdf", "a\0b.pdf", "", "a//b", "./a"]) {
      expect(safeObjectName(bad).error, bad).not.toBeNull();
    }
    expect(safeObjectName("study/mock-1/exam.json").error).toBeNull();
    expect(safeObjectName("2024-final.pdf").error).toBeNull();
    expect(safeObjectName("notes..v2.pdf").error).toBeNull();
  });
});

describe("runJob", () => {
  it("a claimed job runs the command and uploads only changed study files", async () => {
    const objects = await courseObjects();
    const kept = JSON.stringify({ note: "already there" });
    const { files, uploads, store } = fakeFiles({ ...objects, [`${PREFIX}study/kept.json`]: kept });
    const q = fakeQueue();
    const { llm } = studyLlm();

    const result = await runJob(job("prep", {}), env(q.queue, files, llm));

    expect(result).toMatchObject({ status: "done" });
    expect(q.of("finish").map((c) => c.args.slice(2))).toEqual([["done", null]]);
    const uploaded = uploads.map((u) => u.slice(PREFIX.length)).sort();
    expect(uploaded).toEqual(expect.arrayContaining(["course.json", "study/style.json", "study/materials.json", "study/past-questions.json"]));
    expect(uploaded).not.toContain("study/kept.json");
    for (const input of Object.keys(objects)) expect(uploads).not.toContain(input);
    expect(uploaded.every((u) => u === "course.json" || u.startsWith("study/"))).toBe(true);
    expect(store.size).toBeGreaterThan(Object.keys(objects).length);
    expect(q.lines()).toEqual(expect.arrayContaining([expect.stringMatching(/^ok style\.json/)]));
    expect(q.of("reserveForJob")).toHaveLength(1);
  });

  it("losing the heartbeat stops the job without finishing it", async () => {
    let alive = true;
    const q = fakeQueue({ alive: () => alive });
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const llm = fakeLlm({ ping: {} });
    let calls = 0;
    let lastError: string | null = null;
    const result = await runJob(
      job("prep", {}),
      env(q.queue, files, llm, {
        heartbeatMs: 5,
        commands: {
          prep: async (dir, io) => {
            const { mkdir, writeFile } = await import("node:fs/promises");
            await mkdir(path.join(dir, "study"), { recursive: true });
            await writeFile(path.join(dir, "study", "partial.json"), "{}");
            io.log("started");
            for (;;) {
              const r = await io.deps.llm.structured(request);
              if (r.error !== null) {
                lastError = r.error;
                return r;
              }
              calls++;
              if (calls === 3) alive = false;
              await sleep(3);
            }
          },
        },
      }),
    );

    expect(result.status).toBe("lost");
    expect(q.of("finish")).toHaveLength(0);
    expect(uploads).toHaveLength(0);
    expect(lastError).toMatch(/stopped/i);
    // The first call that told the worker it had lost the job; nothing is appended after it.
    const lostAt = q.calls.findIndex((c) => (c.fn === "heartbeat" || c.fn === "appendLines") && c.args.at(-1) === false);
    expect(lostAt).toBeGreaterThanOrEqual(0);
    expect(q.calls.slice(lostAt + 1).filter((c) => c.fn === "appendLines")).toHaveLength(0);
  });

  it("a job over the user's remaining cap fails before any model call", async () => {
    for (const q of [fakeQueue({ spent: 5 }), fakeQueue({ spent: 0, reserve: false })]) {
      const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
      const llm = fakeLlm({ ping: {} });
      let ran = false;
      const result = await runJob(
        job("exam", {}),
        env(q.queue, files, llm, {
          commands: {
            exam: async (_dir, io) => {
              ran = true;
              return io.deps.llm.structured(request);
            },
          },
        }),
      );
      expect(result.status).toBe("failed");
      expect(ran).toBe(false);
      expect(llm.requests).toHaveLength(0);
      const finish = q.of("finish");
      expect(finish).toHaveLength(1);
      expect(finish[0]!.args[2]).toBe("failed");
      expect(String(finish[0]!.args[3])).toMatch(/spend cap/i);
    }
  });

  it("an invite's cap override replaces USER_SPEND_CAP_USD for that user when set", async () => {
    // Spent $6 of the default $5 cap: over it, unless the invite raises this user's cap to $20.
    const raised = fakeQueue({ spent: 6 });
    const asked: string[] = [];
    raised.queue.userCapUsd = async (user) => (asked.push(user), 20);
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(job("exam", {}), env(raised.queue, files, fakeLlm({}), { commands: { exam: async () => ok(null) } }));
    expect(asked).toEqual([USER]);
    expect(result.status).toBe("done");
    expect(raised.of("reserveForJob")[0]!.args[3]).toBe(20);

    // No override (null): the env cap applies, so the same spend is refused.
    const plain = fakeQueue({ spent: 6 });
    plain.queue.userCapUsd = async () => null;
    const refused = await runJob(job("exam", {}), env(plain.queue, fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" }).files, fakeLlm({}), { commands: { exam: async () => ok(null) } }));
    expect(refused.status).toBe("failed");
    expect(String(plain.of("finish")[0]!.args[3])).toMatch(/\$5\.00 spend cap/);
  });

  it("a job whose files include a name with .. fails without running or writing outside its folder", async () => {
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf", [`${PREFIX}study/../../escaped.txt`]: "x" });
    let ran = false;
    const result = await runJob(
      job("prep", {}),
      env(q.queue, files, fakeLlm({}), {
        commands: {
          prep: async () => {
            ran = true;
            return ok(null);
          },
        },
      }),
    );
    expect(result.status).toBe("failed");
    expect(ran).toBe(false);
    expect(String(q.of("finish")[0]!.args[3])).toMatch(/\.\./);
    await expect(stat(path.join(tmpdir(), "escaped.txt"))).rejects.toThrow();
  });

  it("a failed command finishes the job as failed with its message", async () => {
    const q = fakeQueue();
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf", [`${PREFIX}study/mock-1/uploads/1733400000000-0.jpg`]: "jpg" });
    const result = await runJob(
      job("read", { n: 1 }),
      env(q.queue, files, fakeLlm({}), {
        commands: {
          readMock: async () => err("mock 1 does not exist. Make it first.", 422),
        },
      }),
    );
    expect(result.status).toBe("failed");
    expect(q.of("finish").map((c) => c.args.slice(2))).toEqual([["failed", "mock 1 does not exist. Make it first."]]);
    expect(uploads).toHaveLength(0);
  });

  it("the model client a command gets keeps the service's PDF page limit", async () => {
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    let seen: number | undefined;
    const llm = Object.assign(fakeLlm({}), { pdfPagesPerRequest: 20 });
    const result = await runJob(job("prep", {}), env(q.queue, files, llm, { commands: { prep: async (_dir, io) => ((seen = io.deps.llm.pdfPagesPerRequest), ok(null)) } }));
    expect(result.status).toBe("done");
    expect(seen).toBe(20);
  });

  it("a failed command's CLI instructions are replaced with the app's retry sentence", async () => {
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(
      job("exam", {}),
      env(q.queue, files, fakeLlm({}), {
        commands: { exam: async () => err("mock 1: question 1: the writer call failed: Model service error (400): Bad Request. Rerun `npm run study -- exam <course folder>` to retry the failed questions; it keeps mock 1's number.", 502) },
      }),
    );
    expect(result.status).toBe("failed");
    expect(q.of("finish").map((c) => c.args.slice(2))).toEqual([["failed", "mock 1: question 1: the writer call failed: Model service error (400): Bad Request. Try again; answers already paid for are reused."]]);
  });

  it("a command that throws finishes the job as failed with the thrown message", async () => {
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(
      job("prep", {}),
      env(q.queue, files, fakeLlm({}), {
        commands: {
          prep: async () => {
            throw new Error("disk full");
          },
        },
      }),
    );
    expect(result.status).toBe("failed");
    expect(q.of("finish")[0]!.args.slice(2)).toEqual(["failed", "disk full"]);
  });

  it("invalid job input fails before any spend is reserved", async () => {
    const q = fakeQueue();
    const { files } = fakeFiles({});
    const result = await runJob(job("exam", { questions: "lots" }), env(q.queue, files, fakeLlm({})));
    expect(result.status).toBe("failed");
    expect(q.of("reserveForJob")).toHaveLength(0);
    expect(String(q.of("finish")[0]!.args[3])).toMatch(/input/i);
  });

  it("passes the job input to the command: exam options, and the mock's uploads folder and timing to grade", async () => {
    const seen: unknown[] = [];
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}study/mock-2/uploads/1733400000000-0.jpg`]: "jpg" });
    await runJob(
      job("exam", { questions: 6, minutes: 20 }),
      env(q.queue, files, fakeLlm({}), {
        commands: {
          exam: async (_dir, _io, opts) => {
            seen.push(opts);
            return ok(null);
          },
        },
      }),
    );
    const timing = { time_used_minutes: 41, minutes_late: 3 };
    await runJob(
      job("grade", { n: 2, timing }),
      env(q.queue, files, fakeLlm({}), {
        commands: {
          gradeMock: async (dir, n, uploads, _io, t) => {
            seen.push({ n, uploads: uploads.map((u) => path.relative(dir, u)), t });
            return ok(null);
          },
        },
      }),
    );
    expect(seen).toEqual([{ questions: 6, minutes: 20 }, { n: 2, uploads: [path.join("study", "mock-2", "uploads")], t: timing }]);
  });

  it("reserves the job budget, gives the model client that budget, and settles the reservation to the actual spend", async () => {
    const q = fakeQueue({ spent: 4 });
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    let budget: number | undefined;
    let total = 0;
    const llm: LlmClient = {
      spend: () => ({ total_usd: total, calls: 1, cached_calls: 0, by_role: {} }),
      async structured() {
        total += 0.25;
        return err("not used", 500);
      },
    };
    await runJob(
      job("prep", {}),
      env(q.queue, files, llm, {
        maxCallUsd: 0.1,
        makeDeps: ({ budgetUsd: b, userId }) => {
          expect(userId).toBe(USER);
          budget = b;
          return ok(fakeDeps(llm));
        },
        commands: {
          prep: async (_dir, io) => {
            await io.deps.llm.structured(request);
            io.log("one call");
            return ok(null);
          },
        },
      }),
    );
    // Remaining is $1 of the $5 cap, under the $2 per-job cap; the client keeps 4 calls × $0.10 in hand.
    expect(budget).toBe(0.6);
    expect(q.of("reserveForJob")[0]!.args).toEqual([job("prep").id, WORKER, 1, 5, 25]);
    expect(q.of("settleSpend")[0]!.args).toEqual([job("prep").id, WORKER, 0.25]);
    expect(q.of("appendLines").at(-1)!.args[3]).toBe(0.25);
  });
});

describe("workerDeps", () => {
  it("keeps paid answers in CALL_CACHE_DIR, so a retried job is served from the cache", async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), "mts-cache-"));
    cleanups.push(() => rm(cacheDir, { recursive: true, force: true }));
    let fetches = 0;
    const fetchImpl = (async () => {
      fetches++;
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { cost: 0.1 } }), { status: 200 });
    }) as typeof fetch;
    const envVars = { CALL_CACHE_DIR: cacheDir, OPENROUTER_KEY: "test-key" };

    const first = workerDeps({ budgetUsd: 1, userId: USER }, envVars, fetchImpl);
    expect(first.error).toBeNull();
    expect((await first.data!.llm.structured(request)).error).toBeNull();
    expect(first.data!.llm.spend().total_usd).toBe(0.1);
    // Each user's answers sit in their own folder, so deleting a user's data can delete their cache.
    expect(await readdir(cacheDir)).toEqual([USER]);
    expect((await readdir(path.join(cacheDir, USER), { recursive: true })).length).toBeGreaterThan(0);

    const retry = workerDeps({ budgetUsd: 1, userId: USER }, envVars, fetchImpl);
    const again = await retry.data!.llm.structured(request);
    expect(again.error).toBeNull();
    expect(again.data!.meta.cached).toBe(true);
    expect(fetches).toBe(1);
  });

  it("calls Azure Foundry when the worker's environment has AZURE_FOUNDRY_KEY", async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), "mts-cache-"));
    cleanups.push(() => rm(cacheDir, { recursive: true, force: true }));
    const urls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
    }) as typeof fetch;
    const envVars = { CALL_CACHE_DIR: cacheDir, AZURE_FOUNDRY_KEY: "az", AZURE_FOUNDRY_OPENAI_ENDPOINT: "https://x.openai.azure.com/openai/v1" };
    const deps = workerDeps({ budgetUsd: 1, userId: USER }, envVars, fetchImpl);
    expect(deps.error).toBeNull();
    expect(deps.data!.models.write.model).toBe("deepseek/DeepSeek-V4.1-Flash");
    expect((await deps.data!.llm.structured({ ...request, model: "openai/gpt-5-mini" })).error).toBeNull();
    expect(urls).toEqual(["https://x.openai.azure.com/openai/v1/chat/completions"]);
  });

  it("refuses to start without CALL_CACHE_DIR", () => {
    expect(workerDeps({ budgetUsd: 1, userId: USER }, { OPENROUTER_KEY: "k" }).error).toMatch(/CALL_CACHE_DIR/);
  });

  it("refuses a user id that is not a UUID as a cache folder", () => {
    expect(workerDeps({ budgetUsd: 1, userId: "../other" }, { CALL_CACHE_DIR: "/tmp/x", OPENROUTER_KEY: "k" }).error).toMatch(/user/i);
  });
});

describe("workOnce", () => {
  it("claims a job and runs it, and reports idle when the queue is empty", async () => {
    const q = fakeQueue();
    let claims = 0;
    q.queue.claim = async (worker) => {
      claims++;
      expect(worker).toBe(WORKER);
      return claims === 1 ? job("prep", {}) : null;
    };
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    let ran = 0;
    const e = env(q.queue, files, fakeLlm({}), { commands: { prep: async () => (ran++, ok(null)) } });
    expect(await workOnce(e)).toMatchObject({ status: "done" });
    expect(await workOnce(e)).toBeNull();
    expect(ran).toBe(1);
  });
});

describe("chromeArgs", () => {
  it("adds --no-sandbox only when CHROME_NO_SANDBOX=1 (the worker's container sets it)", () => {
    expect(chromeArgs({})).not.toContain("--no-sandbox");
    expect(chromeArgs({ CHROME_NO_SANDBOX: "0" })).not.toContain("--no-sandbox");
    expect(chromeArgs({ CHROME_NO_SANDBOX: "1" })).toContain("--no-sandbox");
    expect(chromeArgs({ CHROME_NO_SANDBOX: "1" })).toContain("--no-first-run");
  });
});

describe("runJob holds its lease through the upload", () => {
  /** A command that writes `count` study files, then ends. */
  const writes = (count: number) => async (dir: string) => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(path.join(dir, "study"), { recursive: true });
    for (let i = 0; i < count; i++) await writeFile(path.join(dir, "study", `out-${i}.json`), `{"i":${i}}`);
    return ok(null);
  };

  it("a job lost between the command's end and the upload uploads nothing and is not finished", async () => {
    let beats = 0;
    // Every heartbeat while the command runs succeeds; the confirmation before the upload says the job is gone.
    const q = fakeQueue({ heartbeat: () => ++beats < 1 });
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { commands: { prep: writes(2) } }));
    expect(result.status).toBe("lost");
    expect(uploads).toHaveLength(0);
    expect(q.of("finish")).toHaveLength(0);
  });

  it("a heartbeat that keeps throwing before the upload is not a confirmation: nothing is uploaded or finished", async () => {
    const q = fakeQueue({
      heartbeat: () => {
        throw new Error("connection reset");
      },
    });
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { confirmRetryMs: 1, commands: { prep: writes(2) } }));
    expect(result.status).toBe("lost");
    expect(uploads).toHaveLength(0);
    expect(q.of("finish")).toHaveLength(0);
    expect(q.of("heartbeat").length).toBeGreaterThanOrEqual(3);
  });

  it("a heartbeat that throws once and then confirms lets the upload go ahead", async () => {
    let beats = 0;
    const q = fakeQueue({
      heartbeat: () => {
        if (++beats === 1) throw new Error("connection reset");
        return true;
      },
    });
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { confirmRetryMs: 1, commands: { prep: writes(1) } }));
    expect(result.status).toBe("done");
    expect(uploads).toHaveLength(1);
  });

  it("a job lost during a slow upload stops uploading at the next file", async () => {
    let alive = true;
    const q = fakeQueue({ alive: () => alive });
    const made = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const files: CourseFiles = {
      ...made.files,
      async upload(name, bytes) {
        await made.files.upload(name, bytes);
        alive = false;
        await sleep(40);
      },
    };
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { heartbeatMs: 5, commands: { prep: writes(4) } }));
    expect(result.status).toBe("lost");
    expect(made.uploads).toHaveLength(1);
    expect(q.of("finish")).toHaveLength(0);
  });
});

describe("runJob spend", () => {
  it("a shutdown stops the job without finishing it and settles the spend at once", async () => {
    const q = fakeQueue();
    const { files, uploads } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const shutdown = new AbortController();
    let total = 0;
    const llm: LlmClient = {
      spend: () => ({ total_usd: total, calls: 1, cached_calls: 0, by_role: {} }),
      async structured<T>() {
        total += 0.1;
        return ok({ value: {} as T, meta: { role: "write" as const, model: "m", cost_usd: 0.1, cached: false } });
      },
    };
    const result = await runJob(
      job("prep", {}),
      env(q.queue, files, llm, {
        signal: shutdown.signal,
        commands: {
          prep: async (dir, io) => {
            await io.deps.llm.structured(request);
            shutdown.abort();
            // A long render that ignores the shutdown: the worker must not wait for it.
            await sleep(60_000);
            return ok(null);
          },
        },
      }),
    );
    expect(result.status).toBe("interrupted");
    expect(q.of("finish")).toHaveLength(0);
    expect(uploads).toHaveLength(0);
    expect(q.of("settleSpend")[0]!.args).toEqual([job("prep").id, WORKER, 0.1]);
  }, 10_000);

  it("never has more model calls in flight than the margin allows for", async () => {
    let inFlight = 0;
    let most = 0;
    const llm: LlmClient = {
      spend: () => ({ total_usd: 0, calls: 0, cached_calls: 0, by_role: {} }),
      async structured<T>() {
        inFlight++;
        most = Math.max(most, inFlight);
        await sleep(5);
        inFlight--;
        return ok({ value: {} as T, meta: { role: "write" as const, model: "m", cost_usd: 0, cached: false } });
      },
    };
    const q = fakeQueue();
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(
      job("prep", {}),
      env(q.queue, files, llm, {
        callConcurrency: 4,
        commands: {
          prep: async (_dir, io) => {
            await Promise.all(Array.from({ length: 12 }, () => io.deps.llm.structured(request)));
            return ok(null);
          },
        },
      }),
    );
    expect(result.status).toBe("done");
    expect(most).toBe(4);
  });

  it("a reservation smaller than the in-flight margin is refused with a readable message", async () => {
    // $0.80 left; 4 calls × $0.25 could be in flight, so even the whole remainder is not enough.
    const q = fakeQueue({ spent: 4.2 });
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const llm = fakeLlm({ ping: {} });
    const result = await runJob(job("prep", {}), env(q.queue, files, llm, { maxCallUsd: 0.25 }));
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/\$0\.80/);
    expect(result.error).toMatch(/\$1\.0\d/);
    expect(q.of("reserveForJob")).toHaveLength(0);
    expect(llm.requests).toHaveLength(0);
  });

  it("a spend lookup that throws finishes the job as failed instead of leaving it running", async () => {
    const q = fakeQueue({ userSpentThrows: true });
    const { files } = fakeFiles({});
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({})));
    expect(result.status).toBe("failed");
    expect(q.of("finish")[0]!.args.slice(2)).toEqual(["failed", expect.stringMatching(/database unreachable/)]);
  });

  it("a job kind inherited from Object.prototype is refused", async () => {
    const q = fakeQueue();
    const result = await runJob(job("toString" as JobRow["kind"], {}), env(q.queue, fakeFiles({}).files, fakeLlm({})));
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/unknown job kind/i);
  });
});

describe("probeCacheDir", () => {
  it("passes for a writable folder and leaves nothing behind", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mts-probe-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    expect((await probeCacheDir(dir)).error).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });

  it("fails with a clear message when the folder cannot be written", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mts-probe-"));
    cleanups.push(async () => {
      await chmod(dir, 0o700);
      await rm(dir, { recursive: true, force: true });
    });
    await chmod(dir, 0o500);
    const probe = await probeCacheDir(dir);
    expect(probe.error).toMatch(/CALL_CACHE_DIR/);
    expect(probe.error).toMatch(/writ/i);
  });
});

describe("runJob settles before finishing", () => {
  it("a failed job settles its spend before finish_job, so finish never refunds spend it did not see", async () => {
    // A failing command, and a course that cannot be mirrored (after the reservation, before the command).
    const courses: Record<string, string>[] = [{ [`${PREFIX}2024-final.pdf`]: "pdf" }, { [`${PREFIX}study/../x`]: "x" }];
    for (const objects of courses) {
      const q = fakeQueue();
      const { files } = fakeFiles(objects);
      const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { commands: { prep: async () => err("boom", 422) } }));
      expect(result.status).toBe("failed");
      const order = q.calls.map((c) => c.fn).filter((fn) => fn === "settleSpend" || fn === "finish");
      expect(order).toEqual(["settleSpend", "finish"]);
    }
  });

  it("a done job retries a settlement whose answer was lost, once", async () => {
    let tries = 0;
    const q = fakeQueue({
      settle: () => {
        if (++tries === 1) throw new Error("socket hang up");
        return true;
      },
    });
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    const result = await runJob(job("prep", {}), env(q.queue, files, fakeLlm({}), { commands: { prep: async () => ok(null) } }));
    expect(result.status).toBe("done");
    expect(q.of("settleSpend")).toHaveLength(2);
  });

  it("a job refused before any reservation does not try to settle", async () => {
    const q = fakeQueue();
    await runJob(job("exam", { questions: "lots" }), env(q.queue, fakeFiles({}).files, fakeLlm({})));
    expect(q.of("settleSpend")).toHaveLength(0);
  });
});

describe("read job records its photos", () => {
  it("a read that finishes writes uploads/read-set.json with the photo names it read; a failed read does not", async () => {
    const photos = { [`${PREFIX}study/mock-1/uploads/1700000000000-1.png`]: "p2", [`${PREFIX}study/mock-1/uploads/1700000000000-0.jpg`]: "p1", [`${PREFIX}study/mock-1/exam.json`]: "{}" };
    const good = fakeFiles(photos);
    const done = await runJob(job("read", { n: 1 }), env(fakeQueue().queue, good.files, fakeLlm({}), { commands: { readMock: async () => ok(null) } }));
    expect(done.status).toBe("done");
    const set = good.store.get(`${PREFIX}study/mock-1/uploads/read-set.json`);
    expect(set && JSON.parse(new TextDecoder().decode(set))).toEqual({ files: ["1700000000000-0.jpg", "1700000000000-1.png"] });

    const bad = fakeFiles(photos);
    await runJob(job("read", { n: 1 }), env(fakeQueue().queue, bad.files, fakeLlm({}), { commands: { readMock: async () => err("could not read", 422) } }));
    expect(bad.uploads).not.toContain(`${PREFIX}study/mock-1/uploads/read-set.json`);
  });
});

describe("runJob: global daily cap", () => {
  it("passes GLOBAL_DAILY_CAP_USD to the reservation, and a day past it fails the job with a readable message before any call", async () => {
    const q = fakeQueue({ reserve: "daily_cap" });
    const { files } = fakeFiles({ [`${PREFIX}2024-final.pdf`]: "pdf" });
    let ran = false;
    const result = await runJob(job("prep"), env(q.queue, files, fakeLlm({}), { dailyCapUsd: 40, commands: { prep: async () => ((ran = true), ok(null)) } }));
    expect(result.status).toBe("failed");
    expect(ran).toBe(false);
    expect(q.of("reserveForJob")[0]!.args[4]).toBe(40);
    expect(String(q.of("finish")[0]!.args[3])).toMatch(/daily spending limit/i);
  });
});

describe("runJob mirrors only what the job needs", () => {
  const course = {
    [`${PREFIX}exam-final.pdf`]: "pdf",
    [`${PREFIX}lecture-week1.pdf`]: "pdf",
    [`${PREFIX}course.json`]: "{}",
    [`${PREFIX}study/style.json`]: "{}",
    [`${PREFIX}study/.generated.json`]: "{}",
    [`${PREFIX}study/.redo-pending`]: "",
    [`${PREFIX}study/notes.txt`]: "n",
    [`${PREFIX}study/mock-1/exam.json`]: "{}",
    [`${PREFIX}study/mock-1/key.json`]: "{}",
    [`${PREFIX}study/mock-1/key.pdf`]: "pdf",
    [`${PREFIX}study/mock-1/uploads/1700000000000-0.jpg`]: "jpg",
    [`${PREFIX}study/mock-2/exam.json`]: "{}",
    [`${PREFIX}study/mock-2/rounds.json`]: "{}",
    [`${PREFIX}study/mock-2/uploads/1700000000000-0.jpg`]: "jpg",
    [`${PREFIX}study/mock-3/rounds.json`]: "{}",
    [`${PREFIX}study/mock-3/blueprint.json`]: "{}",
  };
  async function seen(dir: string, sub = ""): Promise<string[]> {
    const out: string[] = [];
    for (const name of await readdir(path.join(dir, sub))) {
      const rel = sub ? `${sub}/${name}` : name;
      if ((await stat(path.join(dir, rel))).isDirectory()) out.push(...(await seen(dir, rel)));
      else out.push(rel);
    }
    return out.sort();
  }
  async function mirrored(j: JobRow): Promise<string[]> {
    let files: string[] = [];
    const record = async (dir: string) => {
      files = await seen(dir);
      return ok(null);
    };
    const result = await runJob(
      j,
      env(fakeQueue().queue, fakeFiles(course).files, fakeLlm({}), {
        commands: { prep: (dir) => record(dir), exam: (dir) => record(dir), readMock: (dir) => record(dir), gradeMock: (dir) => record(dir) },
      }),
    );
    expect(result.status).toBe("done");
    return files;
  }

  it("prep: the course's own files and the json at the top of study/", async () => {
    expect(await mirrored(job("prep"))).toEqual(["course.json", "exam-final.pdf", "lecture-week1.pdf", "study/.generated.json", "study/style.json"]);
  });

  it("exam: course.json, the files at the top of study/, every mock's exam.json and rounds.json", async () => {
    expect(await mirrored(job("exam"))).toEqual([
      "course.json",
      "study/.generated.json",
      "study/.redo-pending",
      "study/mock-1/exam.json",
      "study/mock-2/exam.json",
      "study/mock-2/rounds.json",
      "study/mock-3/rounds.json",
      "study/notes.txt",
      "study/style.json",
    ]);
  });

  it("read and grade: the json at the top of study/ and that mock's folder", async () => {
    const one = ["study/.generated.json", "study/mock-1/exam.json", "study/mock-1/key.json", "study/mock-1/key.pdf", "study/mock-1/uploads/1700000000000-0.jpg", "study/style.json"];
    expect(await mirrored(job("read", { n: 1 }))).toEqual(one);
    expect(await mirrored(job("grade", { n: 2 }))).toEqual(["study/.generated.json", "study/mock-2/exam.json", "study/mock-2/rounds.json", "study/mock-2/uploads/1700000000000-0.jpg", "study/style.json"]);
  });
});

describe("runJob clears the prep redo marker only after a prep that finished", () => {
  it("removes study/.redo-pending after a successful prep, and keeps it after a failed one or another kind of job", async () => {
    const objects = { [`${PREFIX}exam-final.pdf`]: "pdf", [`${PREFIX}study/.redo-pending`]: "" };
    const good = fakeFiles(objects);
    expect((await runJob(job("prep", { redo: true }), env(fakeQueue().queue, good.files, fakeLlm({}), { commands: { prep: async () => ok(null) } }))).status).toBe("done");
    expect(good.removed).toEqual([`${PREFIX}study/.redo-pending`]);

    const bad = fakeFiles(objects);
    expect((await runJob(job("prep", { redo: true }), env(fakeQueue().queue, bad.files, fakeLlm({}), { commands: { prep: async () => err("no", 502) } }))).status).toBe("failed");
    expect(bad.removed).toEqual([]);
    expect(bad.store.has(`${PREFIX}study/.redo-pending`)).toBe(true);

    const other = fakeFiles({ ...objects, [`${PREFIX}study/mock-1/exam.json`]: "{}" });
    await runJob(job("exam"), env(fakeQueue().queue, other.files, fakeLlm({}), { commands: { exam: async () => ok(null) } }));
    expect(other.removed).toEqual([]);
  });
});

describe("runJob with the real commands on a filtered mirror", () => {
  it.skipIf(chromePath() === null)(
    "prep, then two exam jobs: the second exam sees mock 1 (so it is mock 2 and avoids mock 1's questions)",
    async () => {
      const { files, store } = fakeFiles(await courseObjects());
      const { llm } = studyLlm();
      expect((await runJob(job("prep"), env(fakeQueue().queue, files, llm))).status).toBe("done");
      expect((await runJob(job("exam"), env(fakeQueue().queue, files, llm, { jobCapUsd: 50, userCapUsd: 500 }))).status).toBe("done");
      expect(store.has(`${PREFIX}study/mock-1/exam.json`)).toBe(true);
      const second = await runJob(job("exam"), env(fakeQueue().queue, files, llm, { jobCapUsd: 50, userCapUsd: 500 }));
      expect(second).toMatchObject({ status: "done" });
      expect(store.has(`${PREFIX}study/mock-2/exam.json`)).toBe(true);
      const prompts = (n: number) => (JSON.parse(new TextDecoder().decode(store.get(`${PREFIX}study/mock-${n}/exam.json`)!)) as { questions: { prompt_md: string }[] }).questions.map((q) => q.prompt_md);
      const first = new Set(prompts(1));
      expect(prompts(2).every((p) => !first.has(p))).toBe(true);
    },
    300_000,
  );
});

describe("worker image", () => {
  it("pins node 22 on Debian bookworm and installs util-linux, so the entrypoint's setpriv is there", async () => {
    const dockerfile = await readFile(path.join(process.cwd(), "worker/Dockerfile"), "utf8");
    expect(dockerfile).toMatch(/^FROM node:22-bookworm-slim$/m);
    expect(dockerfile).toMatch(/apt-get install[^\n]*\butil-linux\b/);
    expect(dockerfile).toMatch(/command -v setpriv/);
    expect(await readFile(path.join(process.cwd(), "worker/entrypoint.sh"), "utf8")).toMatch(/exec setpriv /);
  });
});
