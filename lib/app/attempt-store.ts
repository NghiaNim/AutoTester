import { existsSync } from "node:fs";
import { link, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Attempt, AttemptStore } from "@/lib/timer/store";

const FILE = "attempt.json";

export const AttemptSchema = z.object({
  id: z.string().min(1),
  exam_id: z.string(),
  minutes: z.number().positive(),
  extra_time_factor: z.number().positive(),
  started_at: z.string(),
  deadline: z.string(),
  time_up_at: z.string().nullable(),
});

/** Why an attempt.json cannot be used, or null when it is fine (or absent). */
export async function attemptProblem(mockDir: string): Promise<string | null> {
  const file = path.join(mockDir, FILE);
  if (!existsSync(file)) return null;
  try {
    AttemptSchema.parse(JSON.parse(await readFile(file, "utf8")));
    return null;
  } catch (e) {
    return `attempt.json is unreadable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`;
  }
}
const locks = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier call for the same file has finished (a promise-chain mutex). */
function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(file) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(file, tail);
  void tail.then(() => { if (locks.get(file) === tail) locks.delete(file); });
  return run;
}

/** One attempt per mock (creation never overwrites, even across processes; the time-up mark is exactly-once within one server process) , kept in `<mockDir>/attempt.json`; its id is the mock folder's name (`mock-<n>`). */
export class FileAttemptStore implements AttemptStore {
  private readonly file: string;
  private readonly id: string;

  constructor(mockDir: string) {
    this.file = path.join(mockDir, FILE);
    this.id = path.basename(mockDir);
  }

  private async read(): Promise<Attempt | null> {
    if (!existsSync(this.file)) return null;
    try {
      return AttemptSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (e) {
      throw new Error(`attempt.json is unreadable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    }
  }

  /** Writes the file only if none exists (hard link fails with EEXIST), so another process's attempt is never replaced. False when one exists. */
  private async writeNew(attempt: Attempt): Promise<boolean> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmp, JSON.stringify(attempt, null, 2));
    try {
      await link(tmp, this.file);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      await unlink(tmp).catch(() => undefined);
    }
  }

  private async write(attempt: Attempt): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(tmp, JSON.stringify(attempt, null, 2));
    await rename(tmp, this.file);
  }

  /** Starting a mock that already has an attempt returns that attempt: the clock is never restarted. */
  create(input: Omit<Attempt, "id" | "time_up_at">): Promise<Attempt> {
    return withLock(this.file, async () => {
      const existing = await this.read();
      if (existing) return existing;
      const attempt: Attempt = { ...input, id: this.id, time_up_at: null };
      if (await this.writeNew(attempt)) return attempt;
      return (await this.read()) ?? attempt;
    });
  }

  get(id: string): Promise<Attempt | null> {
    if (id !== this.id) return Promise.resolve(null);
    return withLock(this.file, () => this.read());
  }

  setTimeUpOnce(id: string, at: string): Promise<boolean> {
    if (id !== this.id) return Promise.resolve(false);
    return withLock(this.file, async () => {
      const attempt = await this.read();
      if (!attempt || attempt.time_up_at !== null) return false;
      await this.write({ ...attempt, time_up_at: at });
      return true;
    });
  }
}
