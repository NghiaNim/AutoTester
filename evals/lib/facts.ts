import type { PlantedFact } from "./packs";

const WINDOW = 500;

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π",
  rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", chi: "χ", omega: "ω", Delta: "Δ", Sigma: "Σ", Omega: "Ω", Pi: "Π",
  times: "×", cdot: "·", cap: "∩", cup: "∪", mid: "|", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", pm: "±", to: "→", rightarrow: "→", infty: "∞",
};

/** Fold LaTeX math notation (the PDF reader's and the app's math format) to plain text. */
function foldLatex(text: string): string {
  return text
    .replace(/\\(?:text|mathrm|textbf|mathbf)\{([^{}]*)\}/g, "$1")
    .replace(/\\([A-Za-z]+)(?![A-Za-z])/g, (whole, name: string) => LATEX_SYMBOLS[name] ?? whole)
    .replace(/\\%/g, "%")
    .replace(/\\[()[\]]/g, "")
    .replace(/\$/g, "");
}

/** Lower-case, fold look-alike characters and drop all whitespace, so "n − 1" and "n-1" compare equal. */
export function squash(text: string): string {
  return foldLatex(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‐-―−]/g, "-")
    .replace(/[×⋅·]/g, "*")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, "");
}

function positions(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/** True when every needle group appears within one window of squashed text. */
export function factSurvives(fact: Pick<PlantedFact, "needles">, extractedText: string): boolean {
  const haystack = squash(extractedText);
  const groups = fact.needles.map((group) => group.map(squash).filter((n) => n.length > 0));
  const [first, ...rest] = groups;
  if (!first || first.length === 0) return false;
  const anchors = first.flatMap((needle) => positions(haystack, needle));
  return anchors.some((anchor) => {
    const window = haystack.slice(Math.max(0, anchor - WINDOW), anchor + WINDOW);
    return rest.every((group) => group.some((needle) => window.includes(needle)));
  });
}
