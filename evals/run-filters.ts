/** Which runs may write the history and the scoreboard. Kept apart from run.ts, which runs main on import. */

export type RunFilters = { owner: boolean; pack: string[] | undefined; form: string | undefined };

/** A run with any filter covers only part of the gates, so it must not look like a full run. */
export function isFiltered(filters: RunFilters): boolean {
  return filters.owner || filters.pack !== undefined || filters.form !== undefined;
}

export function writesScoreboard(run: { all: boolean; filtered: boolean }): boolean {
  return run.all && !run.filtered;
}

export const FORMS = ["deck", "web", "topic_list", "pdf_deck"] as const;

export type RunArgs = {
  ids: string[];
  all: boolean;
  fresh: boolean;
  holdout: boolean;
  owner: boolean;
  pack: string[] | undefined;
  form: (typeof FORMS)[number] | undefined;
};

/** The flags a person types; `--all` is passed by `npm run eval:all` itself. */
const KNOWN_FLAGS = ["--fresh", "--holdout", "--owner", "--pack", "--form"];

/** Parses the runner's command line. A malformed, unknown or repeated flag is an error, never a silently different run. */
export function parseRunArgs(argv: string[], knownPackIds: string[]): RunArgs | { error: string } {
  const out: RunArgs = { ids: [], all: false, fresh: false, holdout: false, owner: false, pack: undefined, form: undefined };
  let formArg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--pack" || arg === "--form") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return { error: arg === "--pack" ? "--pack needs a comma-separated list of pack ids" : `--form needs one of: ${FORMS.join(", ")}` };
      }
      if (arg === "--pack" ? out.pack !== undefined : formArg !== undefined) {
        return { error: arg === "--pack" ? "--pack given twice; give one comma-separated list of pack ids" : "--form given twice; give one form" };
      }
      i++;
      if (arg === "--pack") {
        const list = value.split(",").map((id) => id.trim()).filter((id) => id !== "");
        if (list.length === 0) return { error: "--pack needs a comma-separated list of pack ids" };
        out.pack = list;
      } else formArg = value;
    } else if (arg === "--all") out.all = true;
    else if (arg === "--fresh") out.fresh = true;
    else if (arg === "--holdout") out.holdout = true;
    else if (arg === "--owner") out.owner = true;
    else if (arg.startsWith("--")) return { error: `unknown flag: ${arg} (known: ${KNOWN_FLAGS.join(", ")})` };
    else out.ids.push(arg.toUpperCase());
  }
  if (formArg !== undefined) {
    if (!(FORMS as readonly string[]).includes(formArg)) return { error: `unknown form: ${formArg}` };
    out.form = formArg as RunArgs["form"];
  }
  const unknown = (out.pack ?? []).filter((id) => !knownPackIds.includes(id));
  if (unknown.length > 0) return { error: `unknown pack id(s): ${unknown.join(", ")} (known: ${knownPackIds.join(", ")})` };
  return out;
}
