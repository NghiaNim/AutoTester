import { MemoryAttemptStore } from "@/lib/timer/store";
import {
  clientRemainingMs,
  estimateOffset,
  markTimeUp,
  remainingMs,
  stampUpload,
  startAttempt,
  warningsDue,
} from "@/lib/timer/timer";
import { EvalDef, every } from "../lib/types";

const MIN = 60_000;
const T0 = new Date("2026-12-04T09:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const TOLERANCE_MS = 1000;

type Scenario = { name: string; run(): Promise<{ ok: boolean; detail: string }> };

const within = (got: number, want: number) => Math.abs(got - want) <= TOLERANCE_MS;

async function skewed(hours: number) {
  const store = new MemoryAttemptStore();
  const a = await startAttempt(store, T0, "e11", 90);
  const skew = hours * 60 * MIN;
  const now = at(20 * MIN);
  const offset = estimateOffset(now, new Date(now.getTime() - 300 + skew), new Date(now.getTime() + 300 + skew));
  const later = at(50 * MIN);
  const got = clientRemainingMs(a, new Date(later.getTime() + skew), offset);
  return { ok: within(got, 40 * MIN), detail: `off by ${Math.abs(got - 40 * MIN)} ms` };
}

const scenarios: Scenario[] = [
  {
    name: "reload",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 60);
      const reloaded = (await store.get(a.id))!;
      const want = 40 * MIN;
      return { ok: within(remainingMs(reloaded, at(20 * MIN)), want), detail: "" };
    },
  },
  {
    name: "close and reopen",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 60);
      const reopened = (await store.get(a.id))!;
      return { ok: within(remainingMs(reopened, at(37 * MIN + 12_345)), 23 * MIN - 12_345), detail: "" };
    },
  },
  {
    name: "second device",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 120);
      const other = (await store.get(a.id))!;
      return { ok: within(remainingMs(other, at(15 * MIN)), 105 * MIN) && other.deadline === a.deadline, detail: "" };
    },
  },
  {
    name: "background tab across a 3-hour exam",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 180);
      // No ticks ran while the tab slept; the first look is 2h59m later.
      const ok = within(remainingMs(a, at(179 * MIN)), 1 * MIN) && remainingMs(a, at(181 * MIN)) === 0;
      return { ok, detail: "" };
    },
  },
  {
    name: "two tabs open at zero",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 30);
      const results = await Promise.all([markTimeUp(store, a.id, at(30 * MIN)), markTimeUp(store, a.id, at(30 * MIN))]);
      const wins = results.filter(Boolean).length;
      return { ok: wins === 1, detail: `${wins} time-up transitions` };
    },
  },
  { name: "device clock +2 h", run: () => skewed(2) },
  { name: "device clock -2 h", run: () => skewed(-2) },
  {
    name: "1.5x extra time",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 60, 1.5);
      const warn = warningsDue(a, at(85 * MIN)).join(",");
      const ok = within(remainingMs(a, at(10 * MIN)), 80 * MIN) && warn === "half,ten,five" && warningsDue(a, at(44 * MIN)).length === 0;
      return { ok, detail: "" };
    },
  },
  {
    name: "upload after time",
    async run() {
      const store = new MemoryAttemptStore();
      const a = await startAttempt(store, T0, "e11", 60);
      const ok = stampUpload(a, at(67 * MIN)).minutes_late === 7 && stampUpload(a, at(59 * MIN)).minutes_late === 0;
      return { ok, detail: "" };
    },
  },
];

export const e11: EvalDef = {
  id: "E11",
  title: "Timer",
  kind: "gate",
  milestone: "M6",
  measure: "Fake-clock tests: reload, close and reopen, second device, background tab across three hours, two tabs at zero, device clock changed, 1.5x extra time, upload after time.",
  bar: "Remaining time correct within one second in every case. Exactly one time-up transition. Late uploads stamped.",

  async run() {
    const failures: string[] = [];
    const byName = new Map<string, boolean>();
    for (const s of scenarios) {
      const r = await s.run();
      byName.set(s.name, r.ok);
      if (!r.ok) failures.push(`${s.name}: ${r.detail || "wrong remaining time"}`);
    }
    const pass = (names: string[]) => names.filter((n) => byName.get(n)).length;
    const timing = scenarios.map((s) => s.name).filter((n) => n !== "two tabs open at zero" && n !== "upload after time");

    // Concurrency: many interleaved calls still give exactly one transition.
    const store = new MemoryAttemptStore();
    const a = await startAttempt(store, T0, "e11", 10);
    const wins = (await Promise.all(Array.from({ length: 50 }, () => markTimeUp(store, a.id, at(10 * MIN))))).filter(Boolean).length;
    if (wins !== 1) failures.push(`50 concurrent markTimeUp calls gave ${wins} transitions`);

    return {
      measures: [
        every("cases with remaining time within one second", pass(timing), timing.length),
        every("time-up transitions are exactly one (two tabs, 50 concurrent calls)", pass(["two tabs open at zero"]) + (wins === 1 ? 1 : 0), 2),
        every("late uploads stamped with minutes late", pass(["upload after time"]), 1),
      ],
      failures,
    };
  },
};
