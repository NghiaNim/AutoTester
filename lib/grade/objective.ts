/** Accepted-answer normalization: trim, collapse whitespace, fold case unless the key is case-sensitive. */
export function normalizeAnswer(text: string, caseSensitive: boolean): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return caseSensitive ? collapsed : collapsed.toLowerCase();
}

/** The first number written in `text` (sign, decimals, thousands commas, exponent), or null. */
export function firstNumber(text: string): number | null {
  const match = /[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[-+]?\d+)?|[-+−]?\.\d+/i.exec(text);
  if (!match) return null;
  const value = Number(match[0].replace(/−/g, "-").replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

/**
 * The option label `text` names, written as "B", "b.", "(B)", "B) text" or "Option B";
 * null unless it names exactly one label that is on the paper.
 */
export function matchOptionLabel(text: string, labels: string[]): string | null {
  const byKey = new Map(labels.map((l) => [l.toLowerCase(), l]));
  const core = text.trim().replace(/^option\s+/i, "");
  const bare = core.replace(/^[([]\s*/, "").replace(/\s*[)\].:]?\s*$/, "");
  const exact = byKey.get(bare.toLowerCase());
  if (exact) return exact;
  // A label followed by ")", "." or ":" and then the option's text, as in "B) Golgi apparatus".
  const lead = /^\(?([^\s().:,]+)[).:]\s+\S/.exec(core);
  return lead ? (byKey.get(lead[1]!.toLowerCase()) ?? null) : null;
}
