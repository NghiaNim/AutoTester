/**
 * Mock exams from a folder of past exams and lecture files.
 *
 *   npm run study -- prep <course folder> [--redo]
 *   npm run study -- exam <course folder> [--questions N] [--minutes M]
 *   npm run study -- key  <course folder> <mock number>
 *
 * Exits 0 on success and 1 on any failure. Spend is capped by STUDY_SPEND_CAP_USD (default 10).
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { createDeps } from "@/lib/config/deps";
import { exam, key, prep } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";

const USAGE = `Usage:
  npm run study -- prep <course folder> [--redo] [--fresh]
      Read the past exams and lecture files; write course.json and the study/ folder.
      --redo rebuilds style.json, materials.json and past-questions.json (it replaces your edits to them).
  npm run study -- exam <course folder> [--questions N] [--minutes M] [--fresh]
      Write the next mock exam to study/mock-<n>/exam.pdf (rerun it to retry failed questions).
  npm run study -- key <course folder> <mock number> [--fresh]
      Write the answer key for a mock to study/mock-<n>/key.pdf.`;

class UsageError extends Error {}

type Parsed = { command: "prep" | "exam" | "key"; course: string; n: number; redo: boolean; fresh: boolean; questions?: number; minutes?: number };

function positiveInt(flag: string, value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n <= 0) throw new UsageError(`${flag} needs a whole number above 0, got ${value === undefined ? "nothing" : `"${value}"`}`);
  return n;
}

function parse(argv: string[]): Parsed {
  const positional: string[] = [];
  const out: Partial<Parsed> = { redo: false, fresh: false };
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
  if (command !== "prep" && command !== "exam" && command !== "key") throw new UsageError(command ? `unknown command "${command}"` : "no command given");
  if (!course) throw new UsageError(`${command} needs the course folder`);
  if (command === "key") {
    if (extra === undefined) throw new UsageError("key needs the mock number, for example: npm run study -- key my-course 1");
    out.n = positiveInt("the mock number", extra);
    if (rest.length > 0) throw new UsageError(`unexpected extra argument "${rest[0]}"`);
  } else if (extra !== undefined) throw new UsageError(`unexpected extra argument "${extra}"`);
  if (command !== "prep" && out.redo) throw new UsageError("--redo only applies to prep");
  if (command !== "exam" && (out.questions !== undefined || out.minutes !== undefined)) throw new UsageError("--questions and --minutes only apply to exam");
  return { ...out, command, course, n: out.n ?? 0 } as Parsed;
}

async function main(): Promise<number> {
  let args: Parsed;
  try {
    args = parse(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n\n${USAGE}`);
    return 1;
  }
  const root = process.cwd();
  const courseDir = path.resolve(root, args.course);
  if (!existsSync(courseDir) || !statSync(courseDir).isDirectory()) {
    console.error(`${courseDir} is not a folder. Give the folder that holds the past exams and lecture files.\n\n${USAGE}`);
    return 1;
  }
  const cap = Number(process.env.STUDY_SPEND_CAP_USD ?? 10);
  if (!Number.isFinite(cap) || cap <= 0) {
    console.error(`STUDY_SPEND_CAP_USD must be a positive number of dollars, got "${process.env.STUDY_SPEND_CAP_USD}". Unset it to use $10.`);
    return 1;
  }
  const created = createDeps(root, { fresh: args.fresh, budgetUsd: cap });
  if (created.error !== null) {
    console.error(`${created.error}\nCheck .env.local (OPENROUTER_KEY and the model settings) and rerun.`);
    return 1;
  }
  const io: StudyIo = { deps: created.data, log: (line) => console.log(line) };
  let result;
  try {
    result =
      args.command === "prep"
        ? await prep(courseDir, io, { redo: args.redo })
        : args.command === "exam"
          ? await exam(courseDir, io, { questions: args.questions, minutes: args.minutes })
          : await key(courseDir, args.n, io);
  } catch (e) {
    result = { data: null, error: `${args.command} stopped unexpectedly: ${e instanceof Error ? e.message : String(e)}. Rerun the same command; answers already paid for are cached.`, status: 500 };
  }
  console.log(`spent $${created.data.llm.spend().total_usd.toFixed(2)} of $${cap.toFixed(2)}`);
  if (result.error !== null) {
    console.error(result.error);
    return 1;
  }
  return 0;
}

main().then((code) => process.exit(code));
