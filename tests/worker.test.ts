import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmClient, StructuredRequest } from "@/lib/openrouter/client";
import { chromeArgs } from "@/lib/render/chrome";
import { err, ok } from "@/lib/utils/result";
import { workerDeps } from "@/worker/deps";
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
function fakeQueue(opts: { spent?: number; reserve?: boolean; alive?: () => boolean } = {}) {
  const calls: Call[] = [];
  const rec = (fn: string, ...args: unknown[]) => calls.push({ fn, args });
  const queue: JobQueue = {
    async claim() {
      return null;
    },
    async heartbeat(job, worker) {
      const alive = opts.alive ? opts.alive() : true;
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
      return opts.spent ?? 0;
    },
    async reserveSpend(user, usd, cap) {
      rec("reserveSpend", user, usd, cap);
      return opts.reserve ?? true;
    },
    async addSpend(user, usd) {
      rec("addSpend", user, usd);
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
  };
  return { files, store, uploads };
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
    for (const bad of ["../x.pdf", "study/../../x", "a..b", "/abs.pdf", "a\\b.pdf", "a\0b.pdf", ""]) {
      expect(safeObjectName(bad).error, bad).not.toBeNull();
    }
    expect(safeObjectName("study/mock-1/exam.json").error).toBeNull();
    expect(safeObjectName("2024-final.pdf").error).toBeNull();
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
    expect(q.of("reserveSpend")).toHaveLength(1);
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
    expect(q.of("reserveSpend")).toHaveLength(0);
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
    // Remaining is $1 of the $5 cap, under the $2 per-job cap.
    expect(budget).toBe(1);
    expect(q.of("reserveSpend")[0]!.args).toEqual([USER, 1, 5]);
    expect(q.of("addSpend")[0]!.args).toEqual([USER, -0.75]);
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
