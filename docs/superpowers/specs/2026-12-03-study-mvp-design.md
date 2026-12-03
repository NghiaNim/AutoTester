# Study MVP: mock exams from any past exams and lecture PDFs

2026-12-03 · Status: proposed, awaiting the owner's approval · Branch: `m1-thin-slice`, then `mvp-study`

## Why

The owner wants to use this app to study for a real final: CME 295 (Transformers & LLMs), probably around 2026-12-09, given that last year's final was on 2025-12-10. Inputs are in `ex/cme_295/`: three past exams (Fall 2025 final, Fall 2025 midterm, Fall 2026 midterm) and lecture slide PDFs 5 to 8 (150 to 170 slides each, about 630 pages). The app should write mock finals that look and read like the real exam, from those lectures, with a key the owner can trust; the owner sits them on paper and gets them graded.

The app must stay general: **whatever the past exams' structure, the mock mirrors it.** CME 295 is the first real case, never a special case.

## The flow the owner runs

```
npm run study -- prep  ex/cme_295            reads the past exams → style; reads the slides → topics by unit
                                             prints both; the owner may edit study/style.json and study/materials.json
npm run study -- exam  ex/cme_295            → ex/cme_295/study/mock-1/exam.pdf   (print it)
   …sit it on paper with the printed time limit…
npm run study -- grade ex/cme_295 1 <photos> → study/mock-1/report.html + key.pdf, total printed
npm run study -- key   ex/cme_295 1          → key.pdf on demand (solutions, rubric, source slides)
npm run study -- exam  ex/cme_295            → mock-2, new questions
```

Behind the commands is the existing seven-stage pipeline, one model role per job: Gemini reads PDFs and handwriting (`extract`, `read`), code plans the structure, Claude writes each question from the slides it cites (`write`), a GPT model answers each question without the key and must agree with it (`solve`, `judge`), Claude grades open answers by rubric (`grade`). Calls are cached by input hash, so a rerun after a failure pays only for what had not finished.

## What the past exams look like (why the current format is not enough)

All three past exams share one structure (checked 2026-12-03): 40 questions, 100 points, 90 minutes, four sections of 25 points, one section per lecture topic ("I. LLM tuning (25 points)"). Each section has eight 1 or 2 point multiple-choice questions (A to D, circle one), then two free-form questions with points per part ("(3+4 points)", "(3+2+2 points)"; parts "(i)", "(ii)", sometimes "(iii)") and one answer box holding the part labels. The per-question points differ from exam to exam. Numbering restarts in each section. General instructions sit under the header. The Fall 2026 midterm is scenario-based, with calculations. Each question sets up its own small scenario, almost always around a teddy bear. The two Fall 2025 exams are mostly recall. Page counts: 9, 11 and 16.

Today's `StyleProfile` gives each section exactly one question type, copies section titles from the samples, has no question parts, and nothing ties a section to a topic. PDF samples and materials are refused (scheduled for M2). There is no answer-key PDF, uploads must be JPEG or PNG, the grade report is JSON, and only objective questions are checked by the solver.

## Goals

1. Any past-exam structure comes out the same in the mock: sections by format or by topic, mixed question types within a section, per-question points, multi-part questions with per-part points, continuous or per-section numbering, general instructions.
2. PDFs everywhere: past exams (text or scanned) and slide decks of hundreds of pages.
3. Every key is checked by an independent solver, free-form questions included.
4. An answer-key PDF with the answer, worked solution, rubric and the source pages for every question.
5. Grading from phone photos (JPEG, PNG, HEIC), with a readable report.
6. Each new mock differs from earlier ones and from the past exams.
7. Evals that prove 1 to 3 on synthetic packs and on the owner's own exams, written before the code.

## Non-goals for the MVP

The web app, accounts, storage, background jobs and the on-screen timer (M6). Choosing models by eval score (M3). Figures and diagrams (listed under "not reproduced", as today). Video. Shared-stem question groups ("Questions 5 to 8 refer to…") and choose-k-of-n sections: the profile lists them under "not reproduced". Weighting the next mock toward weak topics comes right after the MVP.

## Anti-goals

- A wrong key or a wrong grade. Slow is acceptable; wrong is not.
- Questions on content that is not in the materials, or near-copies of past-exam questions.
- Course-specific code: nothing may branch on CME 295, file names or fixture contents.
- Key content in the student PDF.
- Course files, or anything generated from them, in git. (`ex/` and `owner_inputs/` are now git-ignored.)

## Constraints

- Everything in the build spec's "Decisions already made" and "Rules that protect the evals" still holds. No row of "Decisions already made" changes: the CLI is an extra front door, and the web app stays planned for M6.
- Stages stay pure functions; structure (counts, types, points, order, totals) is set by code, never by a model; prompts are versioned files; every model call goes through `deps.llm.structured` with a Zod schema; solver and judge come from a different family than the writer.
- OpenRouter key replaced on 2026-12-03; about $55 of credit. Measured that day: `google/gemini-4-hydrogen` read an 11-page past-exam PDF sent as an OpenRouter `file` part with the `file-parser` plugin set to `native`: correct section titles and counts, 10.3k input tokens, $0.02, 8 seconds. That call reported `is_byok: false`: with the new key, Gemini calls are paid from OpenRouter credit (Google's paid-API terms), not from the owner's free-tier Google key. The cost estimates below assume this.
- Time: the owner should be able to print mock #1 before grading is finished, so the work is ordered for that.

## Approaches considered

| Approach | Trade-off | Verdict |
| --- | --- | --- |
| **A. Extend the existing pipeline** to the structure and inputs above, with a `study` command in front. | About a day or two of work. Keeps code-owned structure, solver verification, caching and the evals. | **Chosen.** |
| B. One-shot generator: one long-context call writes a whole mock from the PDFs. | Fastest to build, but nothing checks the key, the point totals or the structure, and it bypasses every eval. | Rejected: "a wrong key is worse than a slow app". |
| C. Build the web app first (M6). | The intended product, but auth, storage, jobs and screens take a week or more before a first mock. | Later. |

## Design

### 1. Style profile v2: a structure that fits any exam

`schema_version` becomes 2. A section holds an ordered list of question slots instead of one type and a count:

```ts
StyleSection = {
  id: string;                       // s1, s2, …
  basis: "topic" | "format";        // topic: the section covers one theme of the materials
  title_template: string;           // "I. {topic} ({points} points)" | "Part A: Multiple choice" | ""
  instructions: string;
  questions: StyleSlot[];           // one per question, in printed order
}
StyleSlot = { type: QuestionType; points: number; parts: { label: string; points: number }[] | null }
```

- `{topic}` and `{points}` in a title are filled by code: the section's theme and its point total. A format section keeps its literal title.
- A slot with parts is worth the sum of its parts (checked by the schema).
- New profile fields: `general_instructions` (printed under the header) and `layout.part_points` (`"with_question"` prints "(3+4 points)"; `"with_parts"` prints each part's points beside it; `"none"`).
- `question_types[]`, `difficulty_mix`, `voice_notes`, `exemplars`, `not_reproduced`, `disagreements` and the rest of `layout` keep their meaning.
- Several samples: the **first sample listed is primary**. Its structure is mirrored; the others inform voice, difficulty and exemplars; differences are recorded in `disagreements`.
- Helpers replace the removed fields: question count, points per section, type runs per section.
- The two existing packs' gold `style.json` files are converted mechanically to v2. E2's six fields keep their meaning; "section order" becomes the ordered list of type runs in each section (for example `multiple_choice×8, short_answer×2`). E3 compares slot by slot: type, points and parts. Logged in `evals/CHANGELOG.md`; no bar changes.

### 2. Reading PDFs

- The client gains a file part, `{ type: "file", filename, data_url }`. A request that contains one also sends OpenRouter's `file-parser` plugin with `engine: "native"`. The base64 PDF is part of the request body, so the cache key covers it.
- **Materials.** A PDF is split into page ranges (about 20 pages; the builder may tune this) with `pdf-lib`. Each range goes to the `extract` model, which returns `{ pages: [{ page, text }] }`. The text holds all printed text in reading order, equations in LaTeX, tables in Markdown, a one-to-three-sentence description of each diagram or picture, and "" for a blank page. Code checks that every page of the range came back exactly once. It retries once, then fails with an error naming the file and pages. Each page becomes one chunk with source `{ file, page }`. The existing "almost no readable text" error still applies.
- **Samples.** `extractStyle` sends each past-exam PDF whole as a file part, so the model sees its text and its page images together. Samples over 40 pages are refused with a clear error for now.
- Scanned, image-only PDFs take the same path; no text layer is needed.

### 3. Topics grouped into units

The topic-map step returns **units**, broad themes in material order (typically one per lecture or chapter), each with weighted topics and their chunk IDs. `MaterialTopic` gains `unit` (the unit's name), and topics are listed in unit order. Code validates the response as it does today: unknown chunk IDs are dropped, empty topics are dropped and weights are normalized. In `study/materials.json` the owner can rename units, reweight topics or exclude them.

### 4. Planning

- Slots are copied from the style in order (type, points, parts). With `--questions N` each section's type runs scale proportionally, keeping at least one question per run and the printed order.
- **Topic sections:** themes are assigned in material order. When there are as many units as topic sections, they map one to one. With more units, adjacent units merge so the heaviest merged group is as light as possible; the title joins their names. With fewer units, the heaviest units split into contiguous runs of their topics; the title joins the topic names. A topic section's slots draw topics from its own theme by weight.
- **Format sections** draw from all usable topics by weight, as today.
- The blueprint carries the resolved section list (id, title with placeholders filled, instructions) and each slot's parts.
- The "materials too thin" check and the difficulty spread stay as today.

### 5. Writing and verification

- The writer gets the slot's type, points, parts (labels and points), difficulty, section theme, source chunks labelled with file and page, voice notes, exemplars marked "never copy", and, for choice questions, the target option.
- `ExamQuestion` gains `parts: { label, prompt_md, points }[] | null`. The rubric for a question with parts names each part's criteria. A rubric criterion gains `part: string | null`, and the criteria for a part must add up to that part's points.
- **Objective questions:** verified as today, by solver agreement plus the "no other defensible option" check.
- **Free-form questions (new):** the solver writes its own answer from the same chunks, without the key. The judge compares that answer with the reference solution, result by result. A conflict on any requested result, such as a number, a named method or a yes/no claim, rejects the draft, and the reason goes into the retry. Differences in wording are fine.
- **Near-duplicates** are checked against earlier mocks of the course and against the past exams' questions, using today's rule (Jaccard ≥ 0.6). The past exams' question texts come from transcribing the sample PDFs with the same page reader as materials.
- **Recurring motifs** such as the teddy bear travel through `voice_notes` and exemplars. Each question still sets up its own scenario, as in the samples, so there is no exam-level scenario step.
- **A slot that still fails after the retry cap** no longer stops the other slots. In `study` runs every slot runs to the end, so the accepted questions are cached, and the run then fails, listing each failed slot with its rejection reasons. Each rerun of `exam` gives the failed slots a new round number, which goes into the writer request, so they get fresh drafts instead of cached replays; the accepted slots replay from the cache at no cost. From the third round on, a failed slot also moves to the next window of its topic's chunks. The rounds are recorded in the mock folder.

### 6. Rendering

- **Exam PDF.** Shows the general instructions, filled section titles and per-section numbering. Parts are printed as labelled sub-prompts, and points follow `layout.part_points`. A free-form question's answer box holds its part labels; the layout manifest records one box per part (`AnswerBox.part`). `renderExam` still takes no answer key.
- **Answer-key PDF:** `renderAnswerKey(exam, key)` replaces the stub. For each question it shows the question as printed, the correct option or result, the worked solution, the rubric with points, common mistakes and its sources (for example "fall26-cme295-lecture6.pdf, p. 42").

### 7. Reading, grading and the report

- Uploads accept JPEG, PNG and HEIC, with HEIC converted on the way in. A scanned PDF of the pages is a stretch goal for the MVP.
- The reader transcribes each part separately. Grading works as today: objective questions in code, free-form questions against the rubric, totals in code.
- `report.html` shows the total and, per question, the points, the answer as read (with low-confidence readings flagged), feedback, the correct solution and the slides to review. It breaks results down by section, unit and question type, and ends with a "review these pages" list built from the sources of missed points.
- Flagged readings: the owner can correct `readings.json` and rerun `grade`. The rerun reuses the corrected readings and does not read the photos again.

### 8. The `study` command and workspace

`cli/study.ts` and `npm run study -- <command> <course folder>`:

- **`prep`.** On the first run it writes `<course>/course.json`, listing every file as a sample or a material. Files whose names suggest a test (exam, midterm, final, quiz, test, practice) count as samples. The owner can reorder or correct the list; the first sample is primary. `prep` then writes `study/style.json` and `study/materials.json` and prints the structure and the units with their topics. It does not overwrite a file the owner has edited unless given `--redo`.
- **`exam`.** Plans, writes, verifies and renders the next mock to `study/mock-<n>/` (`exam.pdf`, `exam.json`, `key.json`, `rendered.json`). It prints the page count, time and spend. Options: `--questions N` and `--minutes M`.
- **`key <n>`:** writes `key.pdf`.
- **`grade <n> <photos or folder>`:** writes `readings.json`, `report.html` and `key.pdf`, and prints the total.
- Every command prints one line per step, caps spend (`STUDY_SPEND_CAP_USD`, default $10) and prints what it spent. A failure names its step and file.

### 9. Privacy

Course files go only to the model providers, through OpenRouter, as they do today. All generated files stay inside the course folder, which is git-ignored.

## Evals and acceptance tests

A test-writer subagent writes these before the implementation, and they must fail for the right reason first.

**Deterministic acceptance tests** (`npm test`, scripted fake model, no spend):

| ID | Proves |
| --- | --- |
| T1 | Style v2 schema: accepts mixed sections, parts and templates; rejects part points that do not add up, undescribed types and duplicate ids. Both migrated gold files parse. |
| T2 | planExam: slots mirror the style exactly. Topic-section assignment when units are equal to, more than and fewer than the sections. Titles and points filled in. Scaling keeps type runs. |
| T3 | PDF ingestion: page ranges, `{ file, page }` sources, a missing page gives an error, a near-empty PDF gives an error, and the request carries the file part and the native engine. |
| T4 | extractStyle: a PDF sample becomes a file part; the first sample is primary; totals are set by code. |
| T5 | writeExam: part points and rubric checks. An open question whose judge reports a conflict is retried with the reason; one that agrees is accepted. |
| T6 | Rendering: part labels, "(3+4 points)", per-section numbering, general instructions, filled titles, one manifest box per part, no page overflow. The key PDF contains every answer and source; the student PDF contains no key-only text. |
| T7 | HEIC upload normalized; part-level readings. |
| T8 | `study` end to end, offline, on a synthetic course folder with PDF samples and a PDF deck: prep, exam, a second exam that differs from the first, key, and grade on simulated filled pages. The report total equals the expected objective points. |

**Model-backed evals** (paid, cached, run once at MVP acceptance with an estimated $15 to $20):

- **E1, new input types.** A PDF slide deck and an image-only scanned PDF join every pack's materials, with planted facts, some only inside pictures. The bar is unchanged: at least 95% per type. This only reads the files, so it is cheap.
- **E2** on every pack's samples: `worked-midterm`'s PDF samples are scored for the first time, plus a new synthetic dev pack, `topical-final`, and the owner pack `cme295`. `topical-final` uses a different subject, with PDF samples made with LaTeX rather than our Chrome renderer, topic sections that mix multiple choice with multi-part free-form questions, and per-section numbering.
- **E3** on `topical-final` and `cme295` only, with the PDF slide deck as the material form, two generations each: 4 mocks, about 160 questions. The page and word bars are unchanged.
- **The eval runner gains `--pack` and `--form` filters.** A filtered run never writes the gate streak, as today. If a run's projected spend passes $30, the build spec's cap, it stops and asks. The acceptance run should leave at least $25 of credit for the owner's own mocks.

**The owner pack `cme295`.** It lives in git-ignored `owner_inputs/packs/cme295/`: a `pack.json` naming the files in `ex/cme_295/`, and a gold `style.json`. The runner loads owner packs only with `--owner`, and they take part only in E2 and E3, so they need no planted facts, web snapshot or topic list. All three samples share the six E2 fields, so one gold file serves them all: 40 questions; each section's order is `multiple_choice×8, short_answer×2`, four times; the types are multiple choice and short answer; 100 points; 90 minutes; 4 options. The Fall 2025 midterm is held back. The primary, the Fall 2026 midterm, stays in, so E3 tests the structure that `study` copies. The gold counts only after the owner confirms it.
- **Reported:** the regeneration share and the free-form agreement rate on these mocks.
- **Owner check (a light E13):** the owner reads mock #1 and says whether it would pass as a CME 295 exam, and reports any key errors found.

**MVP accepted when** T1 to T8 pass; the regression suite, type check and lint pass; E1 (PDF forms), E2 and E3 pass in one recorded run (the two-run streak stays the rule for milestones); and the owner check is done. Everything else stays unproven and is said so in `PROGRESS.md`.

## Work plan and orchestration

The main agent orchestrates and owns integration and verification. One test-writer subagent owns `tests/` and `evals/` changes for each step. Implementer subagents build against those tests task by task (`superpowers:subagent-driven-development`), and each task gets a review. A final read-only reviewer compares the whole diff with this document. Every subagent uses the superpowers skills (`test-driven-development`, `systematic-debugging`, `verification-before-completion`).

0. **Baseline.** Finish M1 Task 9 (move the slice into `evals/lib/slice.ts` so `tests/slice.test.ts` passes), run `npm run slice` once with the new key (about $1) and commit.
1. **Evals first:** T1 to T8 tests (red), and the `cme295` owner pack with the gold file the owner confirmed. The `topical-final` pack and the new E1 input types are needed only for the acceptance run, so they are built during steps 8 and 9, before that run. That keeps mock #1 early.
2. Style v2 schema, migration, E2 and E3 comparison updates, extract-style prompt v2.
3. PDF reading: client file parts, page splitting, ingestion, sample PDFs. Can run in parallel with step 2.
4. Units in the topic map, and the planner.
5. Writer with parts, and free-form verification.
6. Exam and answer-key rendering.
7. `study prep`, `exam` and `key`. **Checkpoint: the owner prints mock #1.**
8. HEIC, part-level reading, the report and `study grade`.
9. Acceptance: paid evals, final review, the owner check, then docs (README usage, PROGRESS, DECISIONS, the build spec's milestone table) and a commit.

## Cost

Measured: one 11-page PDF read, $0.02. These figures are estimates:

| Item | Cost |
| --- | --- |
| Reading lectures 5 to 8 (about 630 pages), once and then cached | $2 to $3 |
| One 40-question mock, written and verified | $3 to $5 |
| Grading one mock | under $1 |
| MVP acceptance evals | $15 to $20 |

About $55 of credit is available.

## Risks

- **Dense slides lose content in transcription.** Measured by E1's PDF forms and guarded by the page-coverage check.
- **Hard scenario questions cause writer–solver disagreements**, so more regenerations and more spend. The retry cap and spend cap bound it, and the regeneration share is reported.
- **Free-form questions labelled `short_answer` against `worked_problem`.** This affects E2's exactness, not the mock. The owner's gold file settles which label is right.
- **Runtime:** about 80 to 120 model calls per mock at concurrency 4, perhaps 5 to 10 minutes. Progress lines show it working.

## Left to the builder

- Page-range size, and the HEIC library (pure JavaScript preferred). Whether a scanned-PDF upload makes the MVP, and how.
- Prompt wording, how past-exam question texts are segmented for the near-duplicate check, and the exact partition algorithm.
- Report styling and CLI flag parsing.

## Calls made by the orchestrator after the builder check

The owner can overturn any of these.

- Acceptance-run scope and filters, the owner-pack layout, and which sample is held back: see "Evals and acceptance tests".
- Recurring motifs go through voice notes, not an exam-level scenario.
- Failed slots get fresh drafts on rerun and do not stop the other slots.
- The `topical-final` pack is built after mock #1.

## Open questions for the owner

1. Confirm the six gold fields for CME 295 listed under "The owner pack `cme295`".
2. Confirm that the Fall 2026 midterm is the primary sample: same year, the current authors' voice, and the same 4 × (8 + 2) structure as last year's final.
