import type { Attempt, AttemptStore } from "./store";

const MIN = 60_000;

export type Warning = "half" | "ten" | "five";

export async function startAttempt(
  store: AttemptStore,
  now: Date,
  examId: string,
  minutes: number,
  extraTimeFactor = 1,
): Promise<Attempt> {
  return store.create({
    exam_id: examId,
    minutes,
    extra_time_factor: extraTimeFactor,
    started_at: now.toISOString(),
    deadline: new Date(now.getTime() + minutes * extraTimeFactor * MIN).toISOString(),
  });
}

export function remainingMs(attempt: Attempt, serverNow: Date): number {
  return Math.max(0, Date.parse(attempt.deadline) - serverNow.getTime());
}

/** Server time minus the client clock, from one round trip (the reply is stamped at the midpoint). */
export function estimateOffset(serverTime: Date, sentAt: Date, receivedAt: Date): number {
  return serverTime.getTime() - (sentAt.getTime() + receivedAt.getTime()) / 2;
}

export function clientRemainingMs(attempt: Attempt, clientNow: Date, clockOffsetMs: number): number {
  return remainingMs(attempt, new Date(clientNow.getTime() + clockOffsetMs));
}

export function warningsDue(attempt: Attempt, serverNow: Date): Warning[] {
  const total = Date.parse(attempt.deadline) - Date.parse(attempt.started_at);
  const left = remainingMs(attempt, serverNow);
  const due: Warning[] = [];
  if (left <= total / 2) due.push("half");
  if (left <= 10 * MIN) due.push("ten");
  if (left <= 5 * MIN) due.push("five");
  return due;
}

/** True for exactly one caller, once the deadline has been reached. */
export async function markTimeUp(store: AttemptStore, attemptId: string, serverNow: Date): Promise<boolean> {
  const attempt = await store.get(attemptId);
  if (!attempt || remainingMs(attempt, serverNow) > 0) return false;
  return store.setTimeUpOnce(attemptId, serverNow.toISOString());
}

export function stampUpload(attempt: Attempt, serverNow: Date): { minutes_late: number } {
  const late = serverNow.getTime() - Date.parse(attempt.deadline);
  return { minutes_late: late > 0 ? Math.ceil(late / MIN) : 0 };
}
