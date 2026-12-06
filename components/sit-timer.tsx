"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { pickOffset, sitTick } from "@/lib/app/sit-clock";
import type { ClockSample } from "@/lib/app/sit-clock";
import type { Attempt } from "@/lib/timer/store";
import type { Warning } from "@/lib/timer/timer";

const TICK_MS = 250;
const RESYNC_MS = 5 * 60_000;
const MAX_RETRY_MS = 30_000;

const WARNING_TEXT: Record<Warning, string> = {
  half: "Half the time is gone.",
  ten: "Ten minutes left.",
  five: "Five minutes left.",
};

/** Asks the server for its time a few times and keeps the sample with the shortest round trip. */
async function measureOffset(): Promise<number | null> {
  const samples: ClockSample[] = [];
  for (let i = 0; i < 3; i++) {
    try {
      const sentAt = new Date();
      const res = await fetch("/api/time", { cache: "no-store" });
      const receivedAt = new Date();
      if (!res.ok) continue;
      const body = (await res.json()) as { now: string };
      samples.push({ server: new Date(body.now), sentAt, receivedAt });
    } catch {
      // Try the next sample.
    }
  }
  return samples.length > 0 ? pickOffset(samples) : null;
}

/** One short beep. Browsers may block sound until the page has been touched; then it is skipped quietly. */
function beep(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.2;
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    osc.onended = () => void ctx.close();
  } catch {
    // No sound available.
  }
}

type WakeLockSentinelLike = { release(): Promise<void> };
type WakeLockLike = { request(type: "screen"): Promise<WakeLockSentinelLike> };

/** Keeps the screen on while the page is visible, where the browser supports it. */
function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;
    if (!wakeLock) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let live = true;
    const acquire = async () => {
      try {
        const s = await wakeLock.request("screen");
        if (live) sentinel = s;
        else void s.release();
      } catch {
        // Not allowed now (e.g. low battery); ignore.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => undefined);
    };
  }, [active]);
}

/**
 * The sit screen's clock. Remaining time is recomputed every 250 ms from the server's deadline, the client clock and the
 * measured offset; ticks are never counted, so a reload or a second device shows the same time.
 */
export function SitTimer({ attempt, course, n }: { attempt: Attempt; course: string; n: number }) {
  const [offset, setOffset] = useState<number | null>(null);
  const [label, setLabel] = useState<string>("…");
  const [timeUp, setTimeUp] = useState(attempt.time_up_at !== null);
  const [banner, setBanner] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = useRef(new Set<Warning>());
  const reported = useRef(attempt.time_up_at !== null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const sync = async () => {
      const measured = await measureOffset();
      if (!live) return;
      if (measured === null) setProblem("Could not read the app's clock; the time shown uses this device's clock.");
      else setProblem(null);
      setOffset((prev) => measured ?? prev ?? 0);
    };
    void sync();
    const resync = setInterval(() => void sync(), RESYNC_MS);
    return () => {
      live = false;
      clearInterval(resync);
    };
  }, []);

  useEffect(() => {
    if (offset === null) return;
    const api = `/api/c/${encodeURIComponent(course)}/m/${n}/time-up`;
    // Keeps asking until the server confirms (200), backing off to at most 30 s; stops on 403/404 or when the page closes.
    const report = async (delayMs: number) => {
      if (!mounted.current) return;
      let status = 0;
      try {
        status = (await fetch(api, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status;
      } catch {
        status = 0; // network error: try again
      }
      if (status === 200 || status === 403 || status === 404 || !mounted.current) return;
      // 409 means our clock estimate was a moment early; anything else may be the app restarting.
      setTimeout(() => void report(Math.min(delayMs * 2, MAX_RETRY_MS)), delayMs);
    };
    const update = () => {
      const t = sitTick(attempt, new Date(), offset, shown.current);
      setLabel(t.label);
      if (t.newWarnings.length > 0) {
        for (const w of t.newWarnings) shown.current.add(w);
        setBanner(WARNING_TEXT[t.newWarnings[t.newWarnings.length - 1]!]);
        beep();
      }
      if (t.timeUp) {
        setTimeUp(true);
        if (!reported.current) {
          reported.current = true;
          void report(1000);
        }
      }
    };
    update();
    const timer = setInterval(update, TICK_MS);
    return () => clearInterval(timer);
  }, [attempt, offset, course, n]);

  useWakeLock(!timeUp);

  const submit = `/c/${encodeURIComponent(course)}/m/${n}/submit`;
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      {timeUp ? (
        <p role="alert" className="text-4xl font-bold text-red-700 sm:text-6xl dark:text-red-400">
          Time&apos;s up — put your pen down
        </p>
      ) : (
        <>
          <p aria-label="Time left" className="font-mono text-7xl font-bold tabular-nums sm:text-9xl" data-testid="remaining">
            {label}
          </p>
          {banner && (
            <p role="alert" className="rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-xl font-semibold text-amber-900">
              {banner}
            </p>
          )}
        </>
      )}
      {problem && <p className="text-sm text-red-700 dark:text-red-400">{problem}</p>}
      <Link href={submit} className="rounded-lg bg-blue-700 px-5 py-3 text-lg font-semibold text-white hover:bg-blue-800">
        I&apos;m done — submit pages
      </Link>
    </div>
  );
}
