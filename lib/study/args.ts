import { existsSync } from "node:fs";
import path from "node:path";
import { Result, err, ok } from "@/lib/utils/result";

export const USAGE = `Usage:
  npm run study -- prep <course folder> [--redo] [--fresh]
      Read the past exams and lecture files; write course.json and the study/ folder.
      --redo rebuilds style.json, materials.json and past-questions.json (it replaces your edits to them).
  npm run study -- exam <course folder> [--questions N] [--minutes M] [--fresh]
      Write the next mock exam to study/mock-<n>/exam.pdf (rerun it to retry failed questions).
  npm run study -- key <course folder> <mock number> [--fresh]
      Write the answer key for a mock to study/mock-<n>/key.pdf.
  npm run study -- grade <course folder> <mock number> <photos... | folder> [--fresh]
      Read photos of your handwritten answers (JPEG, PNG or HEIC; one folder is read in name order),
      grade the mock, and write readings.json, grade.json, report.html and key.pdf in study/mock-<n>/.
  npm run study -- sheet <course folder> <mock number>
      Write study/mock-<n>/score-sheet.pdf and score-sheet.csv to mark your own paper by hand (free; no key needed).`;

/** The spend cap in dollars: STUDY_SPEND_CAP_USD from the environment or `.env.local` in the package root (loaded first), else 10. */
export function readSpendCap(root: string): Result<number> {
  const envFile = path.join(root, ".env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const cap = Number(process.env.STUDY_SPEND_CAP_USD ?? 10);
  if (!Number.isFinite(cap) || cap <= 0) return err(`STUDY_SPEND_CAP_USD must be a positive number of dollars, got "${process.env.STUDY_SPEND_CAP_USD}". Unset it to use $10.`, 400);
  return ok(cap);
}

export class UsageError extends Error {}

/**
 * A path the user typed, made absolute. npm runs scripts from the package root and passes the shell's own folder
 * as INIT_CWD, so a relative course folder or photo path is resolved against that folder, not the package root.
 */
export function userPath(arg: string, env: Record<string, string | undefined>, cwd: string): string {
  return path.resolve(env.INIT_CWD ?? cwd, arg);
}

export type StudyArgs = { command: "prep" | "exam" | "key" | "grade" | "sheet"; course: string; n: number; uploads: string[]; redo: boolean; fresh: boolean; questions?: number; minutes?: number };

function positiveInt(flag: string, value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n <= 0) throw new UsageError(`${flag} needs a whole number above 0, got ${value === undefined ? "nothing" : `"${value}"`}`);
  return n;
}

/** Reads the command line (without `node script`); throws UsageError with a plain message on bad input. */
export function parseArgs(argv: string[]): StudyArgs {
  const positional: string[] = [];
  const out: Partial<StudyArgs> = { redo: false, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--redo") out.redo = true;
    else if (arg === "--fresh") out.fresh = true;
    else if (arg === "--questions") out.questions = positiveInt(arg, argv[++i]);
    else if (arg === "--minutes") out.minutes = positiveInt(arg, argv[++i]);
    else if (arg.startsWith("--")) throw new UsageError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  const [command, course, extra, ...rest] = positional;
  if (command !== "prep" && command !== "exam" && command !== "key" && command !== "grade" && command !== "sheet") throw new UsageError(command ? `unknown command "${command}"` : "no command given");
  if (!course) throw new UsageError(`${command} needs the course folder`);
  if (command === "grade") {
    if (extra === undefined) throw new UsageError("grade needs the mock number and the photos, for example: npm run study -- grade my-course 1 photos/");
    out.n = positiveInt("the mock number", extra);
    if (rest.length === 0) throw new UsageError("grade needs the photos (files, or one folder of them) after the mock number");
    out.uploads = rest;
  } else if (command === "key" || command === "sheet") {
    if (extra === undefined) throw new UsageError(`${command} needs the mock number, for example: npm run study -- ${command} my-course 1`);
    out.n = positiveInt("the mock number", extra);
    if (rest.length > 0) throw new UsageError(`unexpected extra argument "${rest[0]}"`);
  } else if (extra !== undefined) throw new UsageError(`unexpected extra argument "${extra}"`);
  if (command !== "prep" && out.redo) throw new UsageError("--redo only applies to prep");
  if (command !== "exam" && (out.questions !== undefined || out.minutes !== undefined)) throw new UsageError("--questions and --minutes only apply to exam");
  return { ...out, command, course, n: out.n ?? 0, uploads: out.uploads ?? [] } as StudyArgs;
}
