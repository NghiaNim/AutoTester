/** Two questions at or above this similarity are near-duplicates. */
export const NEAR_DUPLICATE = 0.6;

/** Function words and question boilerplate; sharing them does not make two questions alike. */
const STOP_WORDS = new Set(
  (
    "the and are was were for with that this these those which what who whom whose why how when where from following not nor but " +
    "its his her hers their theirs them they she him you your our ours has have had having into onto than then there here does did done " +
    "about above below all any each both one ones can may might will would should could been being also only such most more less other " +
    "some none every very just true false except best correct statement statements describe describes described explain choose select answer"
  ).split(" "),
);

/** Crude suffix stripping, so "packages", "packaged" and "package" count as one word. */
function stem(word: string): string {
  if (word.endsWith("ss")) return word;
  for (const [suffix, replacement] of [["ies", "i"], ["ing", ""], ["ed", ""], ["es", ""], ["s", ""], ["e", ""], ["y", "i"]] as const) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length) + replacement;
  }
  return word;
}

function terms(text: string): Set<string> {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ");
  return new Set(words.filter((w) => w.length >= 3 && !STOP_WORDS.has(w)).map(stem));
}

/**
 * Jaccard similarity of the content words of two texts: lowercased, punctuation stripped, words of 3 or more
 * letters, stop words dropped, suffixes stripped. 1 means the same words; 0 means none in common.
 */
export function similarity(a: string, b: string): number {
  const x = terms(a);
  const y = terms(b);
  if (x.size === 0 && y.size === 0) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared += 1;
  return shared / (x.size + y.size - shared);
}

/** How many distinct content words `similarity` sees in a text. */
export function contentWordCount(text: string): number {
  return terms(text).size;
}
