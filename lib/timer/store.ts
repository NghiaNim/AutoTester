export type Attempt = {
  id: string;
  exam_id: string;
  minutes: number;
  extra_time_factor: number;
  /** ISO timestamps, set by the server. */
  started_at: string;
  deadline: string;
  time_up_at: string | null;
};

/** What a database-backed store must provide. */
export interface AttemptStore {
  create(attempt: Omit<Attempt, "id" | "time_up_at">): Promise<Attempt>;
  get(id: string): Promise<Attempt | null>;
  /** Compare-and-set: sets time_up_at only if it is still null. True for exactly one caller. */
  setTimeUpOnce(id: string, at: string): Promise<boolean>;
}

export class MemoryAttemptStore implements AttemptStore {
  private attempts = new Map<string, Attempt>();
  private next = 1;

  async create(input: Omit<Attempt, "id" | "time_up_at">): Promise<Attempt> {
    const attempt: Attempt = { ...input, id: `attempt-${this.next++}`, time_up_at: null };
    this.attempts.set(attempt.id, attempt);
    return { ...attempt };
  }

  async get(id: string): Promise<Attempt | null> {
    const a = this.attempts.get(id);
    return a ? { ...a } : null;
  }

  // No await between the check and the write, so interleaved callers cannot both win.
  async setTimeUpOnce(id: string, at: string): Promise<boolean> {
    const a = this.attempts.get(id);
    if (!a || a.time_up_at !== null) return false;
    a.time_up_at = at;
    return true;
  }
}
