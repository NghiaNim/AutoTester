/** What the app (local or hosted) says after a failed paid step: the user retries with a button, never a command. */
export const APP_RETRY = "Try again; answers already paid for are reused.";

/** A sentence that tells the user to run or rerun a CLI command, or to edit course.json. */
const CLI_HINT = /npm run|\brerun\b|\bRun it again\b|course\.json|--fresh|--redo|<course folder>/i;

/**
 * A command's error as the app shows it. The study commands end their errors with CLI instructions ("Rerun `npm run
 * study -- exam <course folder>` …"); those trailing sentences are replaced with APP_RETRY. The first sentence, the
 * reason, is always kept. A message with no such sentence is returned unchanged.
 */
export function appWording(error: string): string {
  const [reason, ...rest] = error.split(/(?<=\.)\s+(?=[A-Z])/);
  const kept = rest.filter((sentence) => !CLI_HINT.test(sentence));
  if (kept.length === rest.length) return error;
  return [reason, ...kept.filter((s) => s !== APP_RETRY), APP_RETRY].join(" ");
}
