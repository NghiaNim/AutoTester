import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Attempt, AttemptStore } from "@/lib/timer/store";

const FILE = "attempt.json";
const locks = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier call for the same file has finished (a promise-chain mutex). */
function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(file) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(file, tail);
  void tail.then(() => { if (locks.get(file) === tail) locks.delete(file); });
  return run;
}

/** One attempt per mock, kept in `<mockDir>/attempt.json`; its id is the mock folder's name (`mock-<n>`). */
export class FileAttemptStore implements AttemptStore {
  private readonly file: string;
  private readonly id: string;

  constructor(mockDir: string) {
    this.file = path.join(mockDir, FILE);
    this.id = path.basename(mockDir);
  }

  private async read(): Promise<Attempt | null> {
    if (!existsSync(this.file)) return null;
    return JSON.parse(await readFile(this.file, "utf8")) as Attempt;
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
      await this.write(attempt);
      return attempt;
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
