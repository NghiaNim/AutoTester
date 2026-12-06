import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { drainDeleteRequests } from "@/worker/deletions";
import type { DeleteRequests } from "@/worker/deletions";
import { runWorker } from "@/worker/loop";
import type { WorkerEnv } from "@/worker/run-job";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function cacheWith(names: string[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "cache-"));
  dirs.push(root);
  for (const n of names) {
    await mkdir(path.join(root, n), { recursive: true });
    await writeFile(path.join(root, n, "answer.json"), "{}");
  }
  return root;
}

function fakeRequests(pending: string[]): DeleteRequests & { done: string[] } {
  const done: string[] = [];
  return {
    done,
    async pending() {
      return pending.filter((u) => !done.includes(u));
    },
    async finish(user) {
      done.push(user);
    },
  } as DeleteRequests & { done: string[] };
}

describe("drainDeleteRequests", () => {
  it("removes <cache>/<uuid> for each request and leaves other users' folders", async () => {
    const root = await cacheWith([A, B]);
    const requests = fakeRequests([A]);
    expect(await drainDeleteRequests(requests, root)).toBe(1);
    expect(await readdir(root)).toEqual([B]);
    expect(requests.done).toEqual([A]);
  });

  it("never removes anything for a user id that is not a uuid, but clears the request", async () => {
    const root = await cacheWith([A, "x"]);
    const requests = fakeRequests(["..", "", ".", "x", `${A}/..`, "/"]);
    await drainDeleteRequests(requests, root);
    expect((await readdir(root)).sort()).toEqual([A, "x"].sort());
    expect(requests.done).toHaveLength(6);
  });

  it("clears a request whose folder is already gone", async () => {
    const root = await cacheWith([]);
    const requests = fakeRequests([A]);
    await drainDeleteRequests(requests, root);
    expect(requests.done).toEqual([A]);
  });
});

describe("runWorker drains delete requests each loop", () => {
  it("calls drain before looking for a job, and keeps going when it fails", async () => {
    const order: string[] = [];
    const controller = new AbortController();
    let drains = 0;
    const env = {
      worker: "w",
      queue: {
        async claim() {
          order.push("claim");
          if (order.filter((o) => o === "claim").length >= 2) controller.abort();
          return null;
        },
      },
    } as unknown as WorkerEnv;
    await runWorker(env, {
      idleMs: 1,
      signal: controller.signal,
      drain: async () => {
        order.push("drain");
        drains += 1;
        if (drains === 1) throw new Error("db down");
      },
    });
    expect(order).toEqual(["drain", "claim", "drain", "claim"]);
  });
});
