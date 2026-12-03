/**
 * The M1 thin slice: one pack from sample tests to a graded report, every stage checked against its schema.
 *
 *   npm run slice -- [--pack fixtures/packs/mc-quiz] [--out evals/runs/slice-<timestamp>] [--fresh]
 *
 * Exits 0 only when every stage succeeds, every output parses, and the objective questions' grade equals the
 * points the simulated answers should earn. Spend is capped by SLICE_SPEND_CAP_USD (default 5).
 */
import path from "node:path";
import { createDeps } from "@/lib/config/deps";
import { runSlice } from "../evals/lib/slice";

function flags(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[arg.slice(2)] = next;
      i++;
    } else out[arg.slice(2)] = true;
  }
  return out;
}

async function main(): Promise<number> {
  const root = process.cwd();
  const args = flags(process.argv.slice(2));
  const packDir = path.resolve(root, typeof args.pack === "string" ? args.pack : "fixtures/packs/mc-quiz");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = path.resolve(root, typeof args.out === "string" ? args.out : path.join("evals", "runs", `slice-${stamp}`));
  const cap = Number(process.env.SLICE_SPEND_CAP_USD ?? 5);
  if (!Number.isFinite(cap) || cap <= 0) {
    console.error(`SLICE_SPEND_CAP_USD must be a positive number of dollars, got ${process.env.SLICE_SPEND_CAP_USD}`);
    return 2;
  }
  const created = createDeps(root, { fresh: args.fresh === true, budgetUsd: cap });
  if (created.error !== null) {
    console.error(created.error);
    return 2;
  }
  console.log(`slice: pack ${path.relative(root, packDir)} → ${path.relative(root, out)} (spend cap $${cap.toFixed(2)})`);
  const result = await runSlice({ packDir, out, deps: created.data, log: (line) => console.log(line) });
  return result.code;
}

main().then((code) => process.exit(code));
