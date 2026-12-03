# Progress

Read this, `DECISIONS.md` and `evals/SCOREBOARD.md` at the start of every session.

## Where things stand (2026-12-03)

**M1 is almost done on branch `m1-thin-slice`; next is the study MVP.** Plan: `docs/superpowers/plans/2026-11-27-m1-thin-slice.md` (9 tasks).

- Tasks 1 to 8 are committed (`af2d3b8`..`d18564f`): all seven stages run, at crude quality. `npm test`: 176 tests pass.
- Task 9: the slice run is now `evals/lib/slice.ts` (`runSlice`) with `cli/slice.ts` as a thin wrapper, tested offline (`tests/slice.test.ts`, 178 tests pass). The key was replaced on 2026-12-03 and works; the live run is described below.
- Slice live run 2026-12-03 PASSED (`npm run slice`, exit 0): 14 of 20 points, objective grade matches the expected 14, 54 model calls, $0.37, 54s. It first failed three ways, now fixed: the topic map left a chunk unassigned (code now attaches it to its nearest neighbour's topic), `oneOf` in the writer's schema was rejected by the provider (the client sends `anyOf`), and option labels printed as "A." made the solver check and the writer disagree (labels are now stored bare; `matchOptionLabel` ignores label punctuation).
- **Next: the study MVP**, so the owner can study for their CME 295 final with mock exams made from their own lecture slides and past exams. Design: `docs/superpowers/specs/2026-12-03-study-mvp-design.md` (proposed, awaiting the owner's approval). It finishes Task 9 first.
- The plan ledger at `.superpowers/sdd/2026-11-27-m1-thin-slice/progress.md` (git-ignored, on this machine only) lists every ruling so far.

The repo lives at **`~/dev/AutoTester`**, outside iCloud. It is the one place to develop, test and push from. `~/Documents/autotester/AutoTester` is a stale copy (see `DECISIONS.md`).

### Built in M0

- Next.js 16 scaffold, Zod contracts (`lib/schemas`), OpenRouter client with cache and spend cap, per-role model config.
- Seven pipeline stages as stubs (`lib/pipeline`) and the stage CLI (`cli/stage.ts`).
- Eval runner, scoreboard, history. E1 to E3 have real scoring; E4 to E13 are registered with their bars.
- Dev packs `mc-quiz` and `worked-midterm`; bad-source fixtures. All synthetic: no owner inputs were supplied.
- `docs/autograder-port.md` (draft).

### Since M0 (2026-11-27)

- `.env.local` exists. `OPENROUTER_KEY` was replaced on 2026-12-03: no per-key limit, about $55 of account credit. Checked that day: `google/gemini-4-hydrogen` read an 11-page PDF sent as an OpenRouter `file` part (`file-parser` plugin, `native` engine) for $0.02, not billed to the Google key (`is_byok: false`). `GEMINI_KEY` is a Google AI Studio free-tier key; no app code reads it yet. The Supabase keys are empty.
- Extract and read moved to `google/gemini-4-hydrogen` (see `DECISIONS.md`).
- Checked by hand: all three provisional model IDs exist on OpenRouter. `gemini-4-hydrogen` returned JSON that passed `StyleProfileSchema` through Gemini's OpenAI-compatible endpoint, with the same request body the client already sends.
- The owner's first real use is the CME 295 final. Its files are in `ex/cme_295/` (git-ignored): three past exams (Fall 2025 final and midterm, Fall 2026 midterm) and the lecture 5 to 8 slide decks, all PDF.
- The Gemini API, called directly with `GEMINI_KEY`, watched a public YouTube URL (passed as `fileData`) on the free tier: speech and what is on screen, about 100 tokens per second of video. OpenRouter refused the same video request: it needs at least $1.00 of account balance for video.

### Known gotchas

- Gemini 4 models think before answering, and thinking tokens count against `max_tokens`. When the budget runs out first, the client now says "The model used its whole token budget (max_tokens N) before answering".
- With the key used until 2026-12-03, OpenRouter used the owner's Google key for Gemini (`is_byok: true`) until the free tier's per-minute limit, then silently fell back to OpenRouter credit.
- The client retries a 429 after 1 s and 4 s, or as long as `Retry-After` asks (up to a minute).
- Never keep the working copy in `~/Documents` or `~/Desktop`: iCloud syncs them, and `tsc`, `eslint` and vitest stall for minutes on file reads after every `npm install`.

### Git

- `m0-harness` (M0, plus the hydrogen switch and the M1 plan) is on GitHub with pull request #1 into `main`. GitHub's `main` still has just the initial commit.
- `m1-thin-slice` branches from `m0-harness` and holds M1 work.
- `wip/pre-wipe-snapshot` on GitHub (`52754a8`) holds the uncommitted files of the old Documents copy as of 2026-11-20. Everything in it is older than M0.

## Blocked

- Nothing for the MVP. Supabase keys are needed from M6.

## Next

1. **Owner:** approve the study MVP design (`docs/superpowers/specs/2026-12-03-study-mvp-design.md`), then confirm the drafted gold `style.json` for CME 295 when it is ready.
2. Finish M1 Task 9 and run `npm run slice` once (about $1).
3. Build the MVP in the design's order; mock #1 prints before grading is finished.
4. Video ingestion is no longer needed for the first real use: the materials turned out to be slide PDFs.

## Open questions for the owner

- Where should the live copies of the web-page fixtures be hosted? (`live_url` is null.)
- The DOCX samples are fixed at 3 pages by explicit page breaks; not checked in Word.
- Everything so far is proven on synthetic data only; the owner's CME 295 files arrived on 2026-12-03.
