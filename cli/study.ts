/**
 * Mock exams from a folder of past exams and lecture files.
 *
 *   npm run study -- prep <course folder> [--redo]
 *   npm run study -- exam <course folder> [--questions N] [--minutes M]
 *   npm run study -- key  <course folder> <mock number>
 *   npm run study -- grade <course folder> <mock number> <photos... | folder>
 *
 * Exits 0 on success and 1 on any failure. Spend is capped by STUDY_SPEND_CAP_USD (default 10).
 */
import { existsSync, statSync } from "node:fs";
import { createDeps } from "@/lib/config/deps";
import { exam, grade, key, prep } from "@/lib/study/commands";
import type { StudyIo } from "@/lib/study/commands";
import { USAGE, UsageError, parseArgs, userPath } from "@/lib/study/args";
import type { StudyArgs } from "@/lib/study/args";

async function main(): Promise<number> {
  let args: StudyArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}\n\n${USAGE}`);
    return 1;
  }
  // The package root holds .env.local and the call cache; the user's paths are relative to the folder they ran npm from.
  const root = process.cwd();
  const courseDir = userPath(args.course, process.env, root);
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
          : args.command === "key"
            ? await key(courseDir, args.n, io)
            : await grade(courseDir, args.n, args.uploads.map((u) => userPath(u, process.env, root)), io);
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

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
