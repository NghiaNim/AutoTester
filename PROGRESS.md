# Progress

Read this, `DECISIONS.md` and `evals/SCOREBOARD.md` at the start of every session.

## Where things stand (2026-11-30)

**M0 is closed; M1 is in progress on branch `m1-thin-slice`.** Plan: `docs/superpowers/plans/2026-11-27-m1-thin-slice.md` (9 tasks), executed inline with the superpowers executing-plans skill.

- Task 1 (shared plumbing) is committed: `af2d3b8`. 88/88 tests, type check and lint clean.
- Task 2 (text extraction and ingestMaterials) is in progress: its tests and prompts are written but not committed, and the code is not written yet.
- **To resume:** run the executing-plans skill on the plan file. The ledger at `.superpowers/sdd/2026-11-27-m1-thin-slice/progress.md` (git-ignored, on this machine only) lists every ruling so far and a handoff note for Task 2.

The repo lives at **`~/dev/AutoTester`**, outside iCloud. It is the one place to develop, test and push from. `~/Documents/autotester/AutoTester` is a stale copy (see `DECISIONS.md`).

### Built in M0

- Next.js 16 scaffold, Zod contracts (`lib/schemas`), OpenRouter client with cache and spend cap, per-role model config.
- Seven pipeline stages as stubs (`lib/pipeline`) and the stage CLI (`cli/stage.ts`).
- Eval runner, scoreboard, history. E1 to E3 have real scoring; E4 to E13 are registered with their bars.
- Dev packs `mc-quiz` and `worked-midterm`; bad-source fixtures. All synthetic: no owner inputs were supplied.
- `docs/autograder-port.md` (draft).

### Since M0 (2026-11-27)

- `.env.local` exists. `OPENROUTER_KEY` works (the key's spend limit is $10; it expires 2026-12-28). `GEMINI_KEY` is a Google AI Studio free-tier key; no app code reads it yet. The Supabase keys are empty.
- Extract and read moved to `google/gemini-4-hydrogen` (see `DECISIONS.md`).
- Checked by hand: all three provisional model IDs exist on OpenRouter. `gemini-4-hydrogen` returned JSON that passed `StyleProfileSchema` through Gemini's OpenAI-compatible endpoint, with the same request body the client already sends.
- The owner's first real use is a final exam. Its materials are **YouTube lecture links and slide decks**. No past or practice exams have been supplied yet.
- The Gemini API, called directly with `GEMINI_KEY`, watched a public YouTube URL (passed as `fileData`) on the free tier: speech and what is on screen, about 100 tokens per second of video. OpenRouter refused the same video request: it needs at least $1.00 of account balance for video.

### Known gotchas

- Gemini 4 models think before answering, and thinking tokens count against `max_tokens`. When the budget runs out first, the client now says "The model used its whole token budget (max_tokens N) before answering".
- OpenRouter uses the owner's Google key for Gemini (`is_byok: true`) until the free tier's per-minute limit, then silently falls back to OpenRouter credit.
- The client retries a 429 after 1 s and 4 s, or as long as `Retry-After` asks (up to a minute).
- Never keep the working copy in `~/Documents` or `~/Desktop`: iCloud syncs them, and `tsc`, `eslint` and vitest stall for minutes on file reads after every `npm install`.

### Git

- `m0-harness` (M0, plus the hydrogen switch and the M1 plan) is on GitHub with pull request #1 into `main`. GitHub's `main` still has just the initial commit.
- `m1-thin-slice` branches from `m0-harness` and holds M1 work.
- `wip/pre-wipe-snapshot` on GitHub (`52754a8`) holds the uncommitted files of the old Documents copy as of 2026-11-20. Everything in it is older than M0.

## Blocked

- **OpenRouter balance is slightly negative** ($50.00 credits against $50.15 used on 2026-11-27). Calls still went through then, but a run may stop with 402. The write, solve, grade and judge roles bill there; one M1 slice run should cost about $1.
- Supabase keys are needed from M6.

## Next

1. **Owner:** say what the final looks like: past or practice exams, or else the question types, number of questions and time limit. Without it the mock test cannot match the real one.
2. **Owner decision:** the build prompt puts video links out of scope and routes every call through OpenRouter. The owner's materials are YouTube links, so supporting them means changing both rows: video ingestion through the Gemini API with `GEMINI_KEY`.
3. **M1 thin slice:** one pack from samples to a graded report on the command line, crude quality, each stage's output valid against its schema. Order: ingestMaterials, extractStyle, planExam, writeExam, renderExam, readSubmission, gradeAttempt.

## Open questions for the owner

- Where should the live copies of the web-page fixtures be hosted? (`live_url` is null.)
- The DOCX samples are fixed at 3 pages by explicit page breaks; not checked in Word.
- No real past tests or materials were supplied, so everything is proven on synthetic data only.
