import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileAttemptStore } from "@/lib/app/attempt-store";
import { markTimeUp, startAttempt } from "@/lib/timer/timer";

let root: string;
let mock: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "mts-att-")); mock = path.join(root, "mock-3"); });
afterEach(() => rm(root, { recursive: true, force: true }));

describe("FileAttemptStore", () => {
  it("an attempt survives a new store instance (reload)", async () => {
    const started = new Date("2026-03-01T10:00:00Z");
    const a = await startAttempt(new FileAttemptStore(mock), started, "exam-1", 30, 1.5);
    expect(a.id).toBe("mock-3");
    const again = await new FileAttemptStore(mock).get("mock-3");
    expect(again).toEqual(a);
    expect(again!.deadline).toBe("2026-03-01T10:45:00.000Z");
    expect(await new FileAttemptStore(mock).get("mock-9")).toBeNull();
    expect((await readdir(mock)).sort()).toEqual(["attempt.json"]);
  });
  it("starting again never restarts the clock", async () => {
    const store = new FileAttemptStore(mock);
    const first = await startAttempt(store, new Date("2026-03-01T10:00:00Z"), "e", 30);
    const second = await startAttempt(store, new Date("2026-03-01T10:20:00Z"), "e", 30);
    expect(second).toEqual(first);
  });
  it("two concurrent markTimeUp calls on the file store give exactly one true", async () => {
    const store = new FileAttemptStore(mock);
    const a = await startAttempt(store, new Date("2026-03-01T10:00:00Z"), "e", 30);
    const late = new Date("2026-03-01T10:31:00Z");
    const results = await Promise.all([markTimeUp(store, a.id, late), markTimeUp(new FileAttemptStore(mock), a.id, late), markTimeUp(store, a.id, late)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await new FileAttemptStore(mock).get(a.id))!.time_up_at).toBe(late.toISOString());
  });
  it("two module instances (no shared lock) never clobber: the second create returns the first attempt", async () => {
    const other = (await (async () => { vi.resetModules(); return import("@/lib/app/attempt-store"); })()).FileAttemptStore;
    const [a, b] = await Promise.all([
      new FileAttemptStore(mock).create({ exam_id: "e", minutes: 30, extra_time_factor: 1, started_at: "2026-03-01T10:00:00.000Z", deadline: "2026-03-01T10:30:00.000Z" }),
      new other(mock).create({ exam_id: "e", minutes: 30, extra_time_factor: 1, started_at: "2026-03-01T10:20:00.000Z", deadline: "2026-03-01T10:50:00.000Z" }),
    ]);
    expect(a.started_at).toBe(b.started_at);
    expect((await new FileAttemptStore(mock).get("mock-3"))!.started_at).toBe(a.started_at);
  });
  it("a corrupt attempt.json gives a clear error", async () => {
    await new FileAttemptStore(mock).create({ exam_id: "e", minutes: 30, extra_time_factor: 1, started_at: "x", deadline: "y" });
    await writeFile(path.join(mock, "attempt.json"), "{nope");
    await expect(new FileAttemptStore(mock).get("mock-3")).rejects.toThrow(/attempt\.json is unreadable/);
  });
});
