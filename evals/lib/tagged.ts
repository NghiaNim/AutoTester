/**
 * Puts text a judge must treat as data in a `<tag>` block. A closing tag for the same block inside the text
 * (any spacing or case) is written as `[/tag]`, so model-produced text cannot end its block early.
 */
export function tagged(tag: string, text: string, attrs: Record<string, string> = {}): string {
  const attributes = Object.entries(attrs).map(([k, v]) => ` ${k}="${v.replace(/"/g, "&quot;")}"`).join("");
  const safe = text.replace(new RegExp(`<\\s*/\\s*${tag}\\s*>`, "gi"), `[/${tag}]`);
  return `<${tag}${attributes}>\n${safe}\n</${tag}>`;
}
