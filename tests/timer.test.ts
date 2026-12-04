import { describe, expect, it } from "vitest";
import {
  clientRemainingMs,
  estimateOffset,
  markTimeUp,
  remainingMs,
  startAttempt,
  stampUpload,
  warningsDue,
} from "@/lib/timer/timer";
import { MemoryAttemptStore } from "@/lib/timer/store";

const MIN = 60_000;
const T0 = new Date("2026-12-04T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("timer", () => {
  it("stores the start and deadline on the server and survives reload", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 180);
    expect(a.deadline).toBe(at(180 * MIN).toISOString());
    const reloaded = (await store.get(a.id))!;
    expect(remainingMs(reloaded, at(30 * MIN))).toBe(150 * MIN);
  });

  it("close and reopen, second device: remaining comes from timestamps", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 60);
    const device2 = (await store.get(a.id))!;
    expect(remainingMs(device2, at(45 * MIN + 5000))).toBe(15 * MIN - 5000);
  });

  it("a background tab across a 3-hour exam is not drifted by missed ticks", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 180);
    expect(remainingMs(a, at(179 * MIN + 59_500))).toBe(500);
    expect(remainingMs(a, at(181 * MIN))).toBe(0);
  });

  it("two tabs open at zero: exactly one time-up", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 10);
    const results = await Promise.all([markTimeUp(store, a.id, at(10 * MIN)), markTimeUp(store, a.id, at(10 * MIN))]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("markTimeUp is true once under concurrent calls", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 10);
    const results = await Promise.all(Array.from({ length: 25 }, () => markTimeUp(store, a.id, at(10 * MIN))));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await markTimeUp(store, a.id, at(11 * MIN))).toBe(false);
  });

  it("markTimeUp is false before the deadline and for unknown attempts", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 10);
    expect(await markTimeUp(store, a.id, at(10 * MIN - 1))).toBe(false);
    expect(await markTimeUp(store, "nope", at(11 * MIN))).toBe(false);
    expect(await markTimeUp(store, a.id, at(10 * MIN))).toBe(true);
  });

  it.each([2, -2])("device clock moved %i h: the offset corrects it", async (hours) => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 90);
    const trueNow = at(20 * MIN);
    const skew = hours * 60 * MIN;
    const sentAt = new Date(trueNow.getTime() - 200 + skew);
    const receivedAt = new Date(trueNow.getTime() + 200 + skew);
    const offset = estimateOffset(trueNow, sentAt, receivedAt);
    const clientNow = new Date(at(50 * MIN).getTime() + skew);
    const err = Math.abs(clientRemainingMs(a, clientNow, offset) - remainingMs(a, at(50 * MIN)));
    expect(err).toBeLessThanOrEqual(1000);
    expect(Math.abs(clientRemainingMs(a, clientNow, 0) - remainingMs(a, at(50 * MIN)))).toBeGreaterThan(1000);
  });

  it("1.5x extra time scales the deadline and the warnings", async () => {
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "exam", 60, 1.5);
    expect(remainingMs(a, T0)).toBe(90 * MIN);
    expect(warningsDue(a, at(44 * MIN))).toEqual([]);
    expect(warningsDue(a, at(45 * MIN))).toEqual(["half"]);
    expect(warningsDue(a, at(80 * MIN))).toEqual(["half", "ten"]);
    expect(warningsDue(a, at(85 * MIN))).toEqual(["half", "ten", "five"]);
  });

  it("default warnings at half time, ten and five minutes", async () => {
    const a = await startAttempt(new MemoryAttemptStore(), T0, "exam", 60);
    expect(warningsDue(a, at(29 * MIN))).toEqual([]);
    expect(warningsDue(a, at(30 * MIN))).toEqual(["half"]);
    expect(warningsDue(a, at(50 * MIN))).toEqual(["half", "ten"]);
    expect(warningsDue(a, at(55 * MIN))).toEqual(["half", "ten", "five"]);
  });

  it("an upload after time is accepted and stamped with minutes late", async () => {
    const a = await startAttempt(new MemoryAttemptStore(), T0, "exam", 60);
    expect(stampUpload(a, at(60 * MIN))).toEqual({ minutes_late: 0 });
    expect(stampUpload(a, at(30 * MIN))).toEqual({ minutes_late: 0 });
    expect(stampUpload(a, at(60 * MIN + 1))).toEqual({ minutes_late: 1 });
    expect(stampUpload(a, at(67 * MIN))).toEqual({ minutes_late: 7 });
  });
});
