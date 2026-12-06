import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
});
