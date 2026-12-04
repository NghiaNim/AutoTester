/** Which runs may write the history and the scoreboard. Kept apart from run.ts, which runs main on import. */

export type RunFilters = { owner: boolean; pack: string[] | undefined; form: string | undefined };

/** A run with any filter covers only part of the gates, so it must not look like a full run. */
export function isFiltered(filters: RunFilters): boolean {
  return filters.owner || filters.pack !== undefined || filters.form !== undefined;
}

export function writesScoreboard(run: { all: boolean; filtered: boolean }): boolean {
  return run.all && !run.filtered;
}
