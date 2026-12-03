# Mock Test Studio

Turns a student's past tests and new study materials into printable, timed mock tests, then grades the handwritten result. Built with Next.js.

Status: milestone M1 (thin slice). All seven pipeline stages run end to end on the command line, at crude quality. See `PROGRESS.md`.

## Setup

```bash
npm install
```

Create `.env.local` with `OPENROUTER_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_KEY`.

Rendering and reading use Google Chrome. It is found at its usual install location; set `CHROME_PATH` to use another Chrome or Chromium.

## Run

```bash
npm run dev          # the app
npm test             # deterministic unit tests, no model calls
npm run typecheck
npm run lint
npm run eval -- E3   # one eval
npm run eval:all     # every gate; rewrites evals/SCOREBOARD.md; exits non-zero if any gate fails
npm run stage        # lists the pipeline stages and their command-line arguments
npm run slice        # one pack from sample tests to a graded report (real model calls; cap SLICE_SPEND_CAP_USD, default $5)
```

Eval flags: `--fresh` ignores the model-call cache, `--holdout` adds the holdout packs.

Slice flags: `--pack <dir>` (default `fixtures/packs/mc-quiz`), `--out <dir>` (default `evals/runs/slice-<timestamp>`), `--fresh`. It writes each stage's JSON, `exam.pdf`, the simulated filled-in pages and `summary.json`, and exits non-zero unless the objective questions are graded exactly as the simulated answers deserve.

## Where things are

- `lib/schemas`: data contracts. `lib/pipeline`: the seven stages. `lib/openrouter`: model client.
- `evals`: runner, definitions, scoreboard, changelog. `fixtures`: style packs and their build script.
- `PROGRESS.md`, `DECISIONS.md`, `evals/SCOREBOARD.md`: read these first.
