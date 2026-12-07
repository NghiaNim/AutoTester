# Mock Test Studio

Turns a student's past tests and new study materials into printable, timed mock tests, then grades the handwritten result. Built with Next.js.

Status: study MVP on the command line (`npm run study`, below), past milestone M1. See `PROGRESS.md`.

## Setup

```bash
npm install
```

Create `.env.local` with the model provider's variables (`AZURE_FOUNDRY_KEY` and `AZURE_FOUNDRY_OPENAI_ENDPOINT` for Azure AI Foundry, the default when the key is set, or `OPENROUTER_KEY`; see docs/hosting.md), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_KEY`.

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

Evals (kind gate unless noted; all use the dev packs, `--holdout` adds the holdout packs):

| Eval | What it checks | Cost |
| --- | --- | --- |
| E1 Ingestion | planted facts found in decks, web pages, PDFs and scanned PDFs; bad sources refused | model calls |
| E2 Style extraction | the six style fields against each pack's gold | model calls |
| E3 Structure and length | sections, counts, points, pages and words of generated tests | model calls, the largest |
| E4 Style match | a blind judge compares generated tests with real samples | model calls |
| E5 Grounding and coverage | each question is supported by its cited text; topics covered; no sample copying | model calls |
| E6 Answer-key correctness | an independent solver agrees with the key; option flags; key position balance | model calls |
| E7 Print-ready PDF | page size, QR codes, leftover markup, clipping, key leaks | Chrome, plus the exam set |
| E8 Reading | page identification, missing/duplicate/foreign pages, options, changed answers, blanks, transcription | model calls; run `npm run fixtures:submissions` first |
| E9 Grading accuracy | objective and open-ended scores and paper totals against gold | model calls; same fixtures |
| E10 Trust | repeat stability, injection pairs, invariants, review flags, feedback agreement | model calls, always some fresh |
| E11 Timer | remaining time, one time-up, late uploads (injected clock) | free |
| E12 End to end | the whole journey in a headless browser | not built (M6) |
| E13 Owner acceptance | the owner's own sign-off | needs `owner_inputs/signoff/E13.json` |
| R1 to R5 (reported) | time, spend per cycle, regeneration share, review-flag rate, exemplar ablation | read from the same runs |

Exact commands and projected spend for each paid gate are in `PROGRESS.md`.

Eval flags: `--fresh` ignores the model-call cache, `--holdout` adds the holdout packs, `--owner` adds the owner's private packs in `owner_inputs/packs` (git-ignored). `--pack a,b` and `--form deck|web|topic_list|pdf_deck` narrow a run; a narrowed or owner run never rewrites the scoreboard or counts toward a streak.

Slice flags: `--pack <dir>` (default `fixtures/packs/mc-quiz`), `--out <dir>` (default `evals/runs/slice-<timestamp>`), `--fresh`. It writes each stage's JSON, `exam.pdf`, the simulated filled-in pages and `summary.json`, and exits non-zero unless the objective questions are graded exactly as the simulated answers deserve.

## Study with it

Put a course in one folder: past exams (any file whose name contains the word exam, midterm, final, quiz, test or practice) and lecture material (everything else). PDF, DOCX, PPTX, PNG and JPEG files are read; other files and the `study/` folder are skipped. Then:

```bash
npm run study -- prep ex/my_course          # reads everything once; writes course.json and study/
npm run study -- exam ex/my_course          # the next mock: study/mock-1/exam.pdf, then mock-2, ...
npm run study -- key ex/my_course 1         # the answer key for mock 1: study/mock-1/key.pdf
npm run study -- grade ex/my_course 1 ~/Desktop/mock1-photos   # phone photos (JPEG, PNG or HEIC) → report
npm run study -- sheet ex/my_course 1       # free: score sheet to mark your own paper by hand
```

- `prep` writes `course.json`, the file list (the first past exam listed is the main style sample; reorder it to change that). It also writes `study/style.json` (sections, question types, points, time), `study/materials.json` (units and topics from the lectures) and `study/past-questions.json`. Edit any of them by hand and later commands keep your edits; `prep --redo` rebuilds them.
- `exam` prints a QR code on every page. If some questions fail verification it says so; run it again and it retries only those. `--questions N` and `--minutes M` override the size and time.
- `grade` takes the photos in any order and writes `readings.json`, `grade.json`, `report.html` (self-contained, opens offline) and `key.pdf` into `study/mock-<n>/`. Answers it read with low confidence are marked for you to check.
- `sheet` writes `study/mock-<n>/score-sheet.pdf` and `score-sheet.csv` from `exam.json`. It makes no model calls and needs no API key. Each row is one question (or one part of a question) labelled as on the printed paper, with columns `question, part, max_points, your_points, notes`; fill in `your_points` while marking your paper by hand. The PDF has the same rows and a total row. The point is to compare the app's grading with yours (evals E9 and E13).
- Every command refuses new model calls once it has spent `STUDY_SPEND_CAP_USD` (default $10); calls already in flight can take it slightly past. It prints what it spent. Model calls are cached in `.cache/llm`, so a rerun on unchanged input is free; `--fresh` ignores the cache. If `prep` stops because the reader kept failing a range of PDF pages, the failing answers are cached too: rerun `npm run study -- prep <course folder> --fresh` to read the file again (this costs a new read). `STUDY_SPEND_CAP_USD` can be set in the shell or in `.env.local`.
- To add lecture files later, list them in `course.json` (`prep` and `exam` name any file in the folder that `course.json` leaves out), delete `study/materials.json` and rerun `prep`: it rebuilds only what is missing and keeps your edits to `style.json`. `prep --redo` rebuilds all three files and replaces your edits.
- If `grade` misread an answer, fix it in `study/mock-<n>/readings.json` and rerun the same `grade` command: it grades the edited readings without reading the photos again.
- E13 owner sign-off: after reviewing three generated tests and sitting one on paper, write `owner_inputs/signoff/E13.json` (the eval only checks that the file exists today; checking its contents is written in M7, so this is the planned format):

  ```json
  {
    "tests": [
      { "mock": 1, "would_pass_as_mine": true },
      { "mock": 2, "would_pass_as_mine": true },
      { "mock": 3, "would_pass_as_mine": false, "notes": "optional" }
    ],
    "key_errors": [{ "mock": 2, "question": 17, "note": "key says B, C is correct" }],
    "sat_paper": { "mock": 1, "owner_total": 31, "ai_total": 33 }
  }
  ```

  `would_pass_as_mine` is your yes/no per test. `key_errors` lists each wrong answer-key entry by question number (empty if none). `owner_total` is the sum of `your_points` from the score sheet and `ai_total` is the total in `grade.json`/`report.html`. The bar: yes on all three, at most one key error per 40 questions, and the totals within 7 points.
- Keep course folders out of git (`ex/` is ignored).

## Use the app

```bash
npm run app    # the local web app (custom server with the LAN gate); prints its address and a QR code for your phone
```

Open the printed address on this machine, or scan the QR code with your phone on the same Wi-Fi to photograph answer pages. Free: browsing, creating courses, adding files, printing, sitting a mock. Costs money (model calls): Read course (prep), Make mock, reading photos and Grading; each shows a paid button and is capped by the spend caps.

## Hosted

The same app runs hosted on Vercel with Supabase (sign-in, database, private storage) and a Docker worker for the paid jobs. Setup, environment variables, spend caps, the smoke check (`npm run smoke -- <site url>`) and the click-through checklist are in `docs/hosting.md`.

## Learn from your slides (local only)

```bash
npm run learn        # then open http://127.0.0.1:3000/learn
```

1. Drop slide decks and documents (PDF, PPTX, DOCX, PNG, JPEG, GIF, WebP) on the page. The app reads every page and organizes them into units and topics in lecture order; a large deck takes a few minutes the first time, and reruns are free from the call cache.
2. Click any slide to open it: PDFs show the original page, and every slide shows the text the app read from it.
3. Tick slides, a topic or a whole unit (or press **Quiz me** beside a topic), pick 5, 10 or 15 questions, and press **Quiz me on N slides**. Questions come only from the chosen slides and pass the same checks as mock-exam questions (an independent solver from another model family, near-duplicate checks against earlier quizzes). The answer key stays on the server until you submit.
4. Answer on screen and press **Check my answers**: choices are scored in code, short answers against a rubric. Each question shows the correct answer, an explanation and links back to the slides it came from. **Retake** answers the same quiz again; **New questions on these slides** writes a different version.

`npm run learn:check -- <deck.pdf> http://127.0.0.1:3000` walks that whole journey in headless Chrome against the running app and fails on any page error (real model calls, about $0.10).

Everything is kept in `learn-data/` (git-ignored; set `LEARN_DIR` to move it). It has no accounts of its own, so it runs only in local mode: with `STUDY_MODE=hosted` (Vercel) the screen and its routes answer 404 and the home page has no link to it. `npm run learn` listens on 127.0.0.1 only. Each background job (organizing, writing a quiz) stops making new model calls past `LEARN_BUDGET_USD` (default $5). Writing, verifying and grading one 5-question quiz cost $0.09 (12 model calls) on 2026-12-06.

## Where things are

- `lib/schemas`: data contracts. `lib/pipeline`: the seven stages. `lib/openrouter`: model client.
- `evals`: runner, definitions, scoreboard, changelog. `fixtures`: style packs and their build script.
- `PROGRESS.md`, `DECISIONS.md`, `evals/SCOREBOARD.md`: read these first.
