/** A source that yields fewer words than this is refused: never generate from empty content. */
export const MIN_SOURCE_WORDS = 20;

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);

/**
 * Splits text on blank lines and packs whole paragraphs into chunks of at most `maxWords` words.
 * A paragraph longer than `maxWords` is cut into `maxWords`-word pieces; a shorter one is never split.
 */
export function chunkText(text: string, maxWords = 250): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let count = 0;
  const flush = () => {
    if (current.length > 0) chunks.push(current.join("\n\n"));
    current = [];
    count = 0;
  };

  for (const paragraph of text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    const words = wordsOf(paragraph);
    if (words.length > maxWords) {
      flush();
      for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords).join(" "));
      continue;
    }
    if (count + words.length > maxWords) flush();
    current.push(paragraph);
    count += words.length;
  }
  flush();
  return chunks;
}

export function wordCount(text: string): number {
  return wordsOf(text).length;
}
