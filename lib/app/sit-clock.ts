import type { Attempt } from "@/lib/timer/store";
import { clientRemainingMs, estimateOffset, warningsDue } from "@/lib/timer/timer";
import type { Warning } from "@/lib/timer/timer";

/** What the sit screen shows at one moment. */
export type SitTick = { remainingMs: number; label: string; timeUp: boolean; newWarnings: Warning[] };

/** One clock sample: the server's time and when the client sent the request and got the reply (client clock). */
export type ClockSample = { server: Date; sentAt: Date; receivedAt: Date };

/** "h:mm:ss" or "m:ss", rounded up to the whole second so the screen reaches 0:00 exactly at the deadline. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (v: number) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Server minus client clock, from the sample with the shortest round trip (the least uncertain one). */
export function pickOffset(samples: ClockSample[]): number {
  let best: ClockSample | null = null;
  const rtt = (x: ClockSample) => x.receivedAt.getTime() - x.sentAt.getTime();
  for (const x of samples) if (best === null || rtt(x) < rtt(best)) best = x;
  return best === null ? 0 : estimateOffset(best.server, best.sentAt, best.receivedAt);
}

/**
 * The sit screen at client time `clientNow`, from timestamps only: the server deadline minus (client clock + offset).
 * `shown`: the warnings this page load has already shown; `newWarnings` are the ones due and not shown yet.
 */
export function sitTick(attempt: Attempt, clientNow: Date, offsetMs: number, shown: ReadonlySet<Warning>): SitTick {
  const remainingMs = clientRemainingMs(attempt, clientNow, offsetMs);
  const serverNow = new Date(clientNow.getTime() + offsetMs);
  const timeUp = remainingMs <= 0;
  const newWarnings = timeUp ? [] : warningsDue(attempt, serverNow).filter((w) => !shown.has(w));
  return { remainingMs, label: formatRemaining(remainingMs), timeUp, newWarnings };
}
