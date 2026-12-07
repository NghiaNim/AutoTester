# Progress

Read this, `DECISIONS.md` and `evals/SCOREBOARD.md` at the start of every session.

## Learn mode (2026-12-06)

**Upload slides, browse them by topic, and quiz yourself on chosen slides, in the browser: `npm run learn`, then `/learn`.** Owner's request; spec `docs/superpowers/specs/2026-12-06-learn-interactive-design.md`; how to use it: README, "Learn from your slides".

- Built: `lib/learn/` (quiz style, outline, selection, quiz plan/write/grade/views, on-disk store), `lib/services/learn.ts` (organize, background quiz jobs, submit), thin routes under `app/api/learn/`, the `/learn` screen. It reuses `ingestMaterials`, `planExam`, `writeExam` and `gradeAttempt`; no new prompts.
- Checks: 59 new vitest tests (`tests/learn-*.test.ts`), including one that the quiz view and the quiz state before submission carry no key text. `npm test` (638 passing), typecheck, lint and `next build` pass.
- Review (read-only subagent): nothing critical; key and HTML handling confirmed. Fixed with tests first:
  - a delete during organizing broke the rerun;
  - jobs were forgotten on a dev reload;
  - "ready" flashed between runs;
  - two quiz starts at once took the same version;
  - a re-uploaded file name inherited old quizzes' slide IDs;
  - every rerun shared one spend cap.
- Proven live on 2026-12-06, through the running app's HTTP routes on the synthetic `topical-final` deck (18 PDF pages):
  - organizing gave 6 topics in deck order;
  - a 5-question quiz on two topics was written and verified in about 50 s;
  - the questions cited their pages and the pre-submission view carried no key;
  - grading scored 4.7 of 6 with rubric feedback on the short answer;
  - writing and grading cost $0.09.
- Proven in a browser: `npm run learn:check -- <deck.pdf> <base URL>` drives `/learn` in headless Chrome. It uploads, waits for the topics, opens a slide, ticks two topics, makes a 5-question quiz, answers it, checks the answers, opens a source slide and checks phone width, failing on any page error. It passed on the `topical-final` deck on 2026-12-06 (3 of 6 with deliberately mixed answers). It makes real model calls (about $0.10).
- Not proven yet:
  - It has not been run on the owner's own decks.
  - No eval covers quiz quality; E3 to E6 cover the shared writer only for printed exams.
- Known limits:
  - One file with almost no readable text blocks organizing the whole library until it is removed. The error names the file, and the earlier outline is kept.
  - `$…$` inside code is rendered as math. This comes from the shared renderer and was there before for print.
  - Uploading the same file twice adds it twice ("deck (2).pdf"); identical uploads are not detected.
  - Job status lives in the server process. A quiz being written when the server stops shows as interrupted; write it again.

## Where things stand (2026-12-03, evening)

**The study MVP works on the owner's course: `npm run study` made mock #1 for CME 295, ready to print.** Branch `mvp-study` (not pushed). Spec: `docs/superpowers/specs/2026-12-03-study-mvp-design.md`; plan: `docs/superpowers/plans/2026-12-03-study-mvp.md` (Tasks 0 to 8). How to use it: README, "Study with it".

- **M1 is done** (Task 0): the slice passed live, 14 of 20 points as expected, $0.37.
- **Built and reviewed:**
  - style profile v2 (mixed sections, multi-part questions, topic sections; `extract-style.v3`);
  - PDF reading through Gemini file parts, byte-stable so reruns are free;
  - units and unit-based planning;
  - free-form answer verification (independent solver plus judge);
  - per-part answer boxes and the answer-key PDF;
  - `study prep | exam | key | grade`, with HEIC photos and a self-contained report;
  - owner packs and filtered eval runs;
  - the `topical-final` dev pack.
- **Final whole-branch review** (opus) found no critical issues. Its six important findings were fixed in one wave:
  - mocks now walk on through each topic's pages, version by version;
  - files the course folder has but `course.json` lacks are named;
  - the key shows each question with its options;
  - a draft cannot drop parts;
  - matching keys get a solver;
  - photo exams of several pages are refused with a clear message.
- **Checks:** `npm test` has 389 tests passing (1 skipped); typecheck and lint are clean.

### Proven on which data

- **E1 Ingestion PASS** on the 3 dev packs, `npm run eval -- E1 E2 --owner`. Planted facts were found 45/45 in each of four forms: slide deck, web page, PDF deck and scanned PDF. Topic lists 3/3, bad sources refused 11/11, empty materials blocked 1/1. $0.17 with the cache, 1m58s. The first try lost 8 formula facts that the reader had written in LaTeX; the matcher now folds LaTeX (see `DECISIONS.md`).
- **E2 Style extraction PASS** in the same run. All six fields were exact on 9/9 dev samples, and on 3/3 owner samples (the owner pack tuned `extract-style.v3`; this is not independent evidence, and a holdout pack of the same shape must confirm the rule before M7).
- **E3 Structure and length** (`npm run eval -- E3 --owner --pack topical-final,cme295 --form pdf_deck`, final code): sections, order, counts and points exact on 4/4 mocks (2 `topical-final`, 2 owner). `topical-final` passes everything. The owner's mocks miss the pages bar on both (19 and 17 pages against the samples' mean of 12.0) and the words bar on one (3562 against a mean of 2912, +22%). That is the bar question under Blocked. $1.72, 3m10s. Getting here took three general fixes:
  - the writer's option length now comes from the teacher's own questions (wordy options had put `topical-final` 50% over);
  - points labels are never printed twice;
  - duplicate stems are rejected, with the duplicated text shown to the writer.
- Logs of every acceptance run: `evals/runs/acceptance-2026-12-03/` (git-ignored).
- **Owner's course,** live through `npm run study`:
  - `prep`: style 95 s, 632 lecture pages 528 s, past questions 206 s; $2.97 in all, the first time only.
  - `exam`: 40 questions in 149 s plus an 8 s render, $2.88 for mock #1; no question failed.
  - `key`: free from saved answers.
  - Style regenerated with v3 for $0.16.
  - Mock #1 is 17 pages. It is `ex/cme_295/study/mock-1/exam.pdf`, with `key.pdf` beside it.

### Not proven yet

- `grade` on real handwriting. It is tested offline only (fake model) and has not been run live on photos.
- E4 to E13: no scoring yet, apart from what the slice covers. The owner reading mock #1 is the light version of E13.
- Full `npm run eval:all` streaks. Filtered and owner runs never count toward a streak.
- The web form of E3 on the dev packs. Web pages are chunked by 250 words, so a ~700-word page gives about 3 chunks. The "too thin" rule (at most 2 questions per chunk) would refuse the 20- and 21-question dev exams from the web form.
- **Known limits, recorded and not fixed:**
  - A PDF range the reader keeps failing is cached, so only `--fresh` retries it.
  - With two photos of one page, the first copy is graded (a `DECISIONS.md` row).
  - A question taller than a page is clipped without warning.
  - `key` and `grade` use the current `style.json` layout for old mocks.
  - Each mock's writer calls include every earlier mock's stems, so mocks get slowly dearer.
  - A question's sources list its whole 8-page window, not the pages it used.
- Two corrections were made by hand in the owner's `study/style.json`. The extracted 7-line answer boxes became 13 lines, matching the real exam. The cover line ("Duration … Total number of points …") was taken out of `general_instructions`. A later prompt version should get both right; E2 does not measure them.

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
- The Read tool cannot render PDF pages here (no `pdftoppm`). To look at pages, copy them into a small PDF with `pdf-lib` and read that whole.
- Never keep the working copy in `~/Documents` or `~/Desktop`: iCloud syncs them, and `tsc`, `eslint` and vitest stall for minutes on file reads after every `npm install`.

### Git

- `m0-harness` (M0, plus the hydrogen switch and the M1 plan) is on GitHub with pull request #1 into `main`. GitHub's `main` still has just the initial commit.
- `m1-thin-slice` branches from `m0-harness` and holds M1 work.
- `mvp-study` branches from `m1-thin-slice` (`d18564f`) and holds the study MVP. Not pushed.
- `wip/pre-wipe-snapshot` on GitHub (`52754a8`) holds the uncommitted files of the old Documents copy as of 2026-11-20. Everything in it is older than M0.

## Blocked

- **Owner: E3's length bars on the owner's course.** Each mock must be within 1.8 pages and 20% of the words of the samples' mean (12.0 pages, 2912 words). Your three CME exams differ a lot: 16 pages and 3783 words for Fall 2026, the primary; 11 and 2995 for the Fall 2025 final; 9 and 1958 for the Fall 2025 midterm, which is held back. The mocks are 17 to 19 pages and 3562 words or fewer, which is close to the primary: words 6% under it, pages up to 3 over. The bars and the pack's numbers are unchanged, because the build spec says to show the evidence and ask. Choose one:
  - keep the bar, which means mocks shorter than the exam you chose as the model;
  - measure against the primary sample;
  - measure against the range of the samples.
- Supabase keys are needed from M6.

## Next

1. **Owner:** print mock #1 and sit it (90 minutes), then photograph the pages and run `npm run study -- grade ex/cme_295 1 <photos folder>`. Say whether it would pass as a CME 295 exam and whether any key is wrong.
2. **Owner:** decide the E3 length bars for your course (above).
3. More mocks: `npm run study -- exam ex/cme_295` makes mock 2, 3, … (each about $3 and 2.5 minutes), avoiding earlier mocks' and past exams' questions.
4. Then M2 to M7 as in the build prompt; the web app (M6) reuses the same stages.

## Open questions for the owner

- Where should the live copies of the web-page fixtures be hosted? (`live_url` is null.)
- The DOCX samples are fixed at 3 pages by explicit page breaks; not checked in Word.
