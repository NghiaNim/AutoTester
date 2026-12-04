export const USAGE = `Usage:
  npm run study -- prep <course folder> [--redo] [--fresh]
      Read the past exams and lecture files; write course.json and the study/ folder.
      --redo rebuilds style.json, materials.json and past-questions.json (it replaces your edits to them).
  npm run study -- exam <course folder> [--questions N] [--minutes M] [--fresh]
      Write the next mock exam to study/mock-<n>/exam.pdf (rerun it to retry failed questions).
  npm run study -- key <course folder> <mock number> [--fresh]
      Write the answer key for a mock to study/mock-<n>/key.pdf.`;

export class UsageError extends Error {}

export type StudyArgs = { command: "prep" | "exam" | "key"; course: string; n: number; redo: boolean; fresh: boolean; questions?: number; minutes?: number };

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
  if (command !== "prep" && command !== "exam" && command !== "key") throw new UsageError(command ? `unknown command "${command}"` : "no command given");
  if (!course) throw new UsageError(`${command} needs the course folder`);
  if (command === "key") {
    if (extra === undefined) throw new UsageError("key needs the mock number, for example: npm run study -- key my-course 1");
    out.n = positiveInt("the mock number", extra);
    if (rest.length > 0) throw new UsageError(`unexpected extra argument "${rest[0]}"`);
  } else if (extra !== undefined) throw new UsageError(`unexpected extra argument "${extra}"`);
  if (command !== "prep" && out.redo) throw new UsageError("--redo only applies to prep");
  if (command !== "exam" && (out.questions !== undefined || out.minutes !== undefined)) throw new UsageError("--questions and --minutes only apply to exam");
  return { ...out, command, course, n: out.n ?? 0 } as StudyArgs;
}
