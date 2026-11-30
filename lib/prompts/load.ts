import { readFile } from "node:fs/promises";
import path from "node:path";

export type Prompt = { version: string; text: string };

/** Prompts live in versioned files, `prompts/<name>.v<N>.md`. The version string goes into every cache key. */
export async function loadPrompt(name: string, version = 1, dir = path.join(process.cwd(), "prompts")): Promise<Prompt> {
  const file = path.join(dir, `${name}.v${version}.md`);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    throw new Error(`Prompt file not found: ${file}`);
  }
  return { version: `${name}.v${version}`, text: text.trim() };
}

/** Replaces each `{{key}}`. A placeholder with no value is a bug, so it throws instead of sending it to a model. */
export function fillPrompt(text: string, vars: Record<string, string>): string {
  const missing = new Set<string>();
  const filled = text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key: string) => {
    if (key in vars) return vars[key]!;
    missing.add(key);
    return match;
  });
  if (missing.size > 0) throw new Error(`Prompt placeholders without a value: ${[...missing].join(", ")}`);
  return filled;
}
