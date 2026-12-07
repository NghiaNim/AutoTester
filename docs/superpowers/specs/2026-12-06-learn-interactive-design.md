# Learn: organize my slides and quiz me on them

2026-12-06 · owner request via `/goal`

## Intent

The owner wants to study their materials interactively, not only through printed mocks:

> When I upload my slides and materials, it should automatically organize my topics and let me access my slides.
> When I choose the slides, it should generate quizzes so I test my understanding.

Success means: in the browser, a learner uploads slide decks and documents, sees them organized into units and topics
without doing anything else, opens any slide, ticks the slides (or whole topics) they want to practise, and gets a
short quiz on exactly those slides. They answer it on screen, submit, and see what they got right and wrong, the
correct answers with explanations, and links back to the slides each question came from.

## Goals

- Upload PDF, PPTX, DOCX and images from the browser; organizing starts by itself and shows progress or a clear error.
- An outline: units → topics → slides, in the order of the materials. Each slide shows its file and page/slide number
  and a one-line title.
- A slide viewer: the original page for PDFs (the browser's PDF viewer at that page) and images, plus the text the app
  read from it for every kind of file.
- Pick slides one by one or a whole topic or unit, choose a quiz size (5, 10 or 15 questions), generate.
- Quiz questions come only from the chosen slides and pass the same checks as mock-exam questions: code checks, an
  independent solver from another model family, near-duplicate rejection (including earlier quizzes).
- Answer on screen: multiple choice, true/false, short answer. The answer key never reaches the browser before submission.
- Results: score computed in code, per-question feedback, correct answer and explanation, and the source slides.
- Earlier quizzes stay listed and can be reopened. A new quiz on the same slides is a new version and differs.
- A material can be deleted; the outline is rebuilt.

## Non-goals

- Accounts, Supabase, multi-user access: this runs on the learner's own machine (localhost) until M6 brings auth.
- Spaced repetition, progress over time, flashcards.
- Printing quizzes; the printed mock flow (`npm run study`) is unchanged.
- Reweighting/excluding topics in the UI (the spec's materials screen; later).

## Anti-goals

- A quiz question whose key is wrong or that is not supported by the chosen slides. Correctness first, as everywhere.
- The key in any API response before the quiz is submitted.
- Quizzes that ask about slide layout or wording trivia instead of the ideas.

## Constraints

- Build spec: core stays pure library functions; the web app is a thin shell. Reuse the stages:
  `ingestMaterials` (chunks + unit/topic map), `planExam` and `writeExam` (verified questions), `gradeAttempt`
  (objective in code, open by rubric). Next.js 16 with `cacheComponents` on.
- The build spec lists "on-screen test taking" as out of scope for v1. The owner's request adds it for this study
  mode only; recorded in `DECISIONS.md`.
- Model calls go through the existing client with the call cache; a per-job spend cap (`LEARN_BUDGET_USD`, default 5).

## Approaches

1. **Reuse the exam pipeline with a built-in quiz style (chosen).** A fixed `StyleProfile` describes a quiz (MC with
   A–D, true/false, short answer). The selection narrows the `MaterialSet` to the chosen chunks; `planExam` lays out
   the quiz; `writeExam` writes and verifies it; `gradeAttempt` grades typed answers turned into a `ReadingSet` with
   confidence 1. Every correctness check already built applies for free.
2. A new lightweight quiz writer (one model call for the whole quiz, no solver). Cheaper and faster, but drops
   verification, which the spec says matters most. Rejected.
3. Generate flashcards instead of quizzes. Not what was asked.

## Design

### Data on disk

`LEARN_DIR` (default `<repo>/learn-data/`, git-ignored):

```
library.json          { materials: Material[], organize: JobStatus, quizzes: QuizMeta[] }
files/<materialId><ext>
material-set.json     MaterialSet from ingestMaterials over all materials
quizzes/<quizId>/exam.json   Exam (no key)
quizzes/<quizId>/key.json    AnswerKey (server only)
quizzes/<quizId>/attempts/<n>.json  { answers, report, submitted_at }
```

`Material = { id, name, mime, size, added_at }` — `name` is the original file name, made unique (`deck (2).pdf`); it is
the `InputFile.name`, so chunk sources point back to it. `JobStatus = { state: "idle"|"running"|"ready"|"failed", error, updated_at }`.
`QuizMeta = { id, title, chunk_ids, size, version, created_at, status: JobStatus }`.

### Library (`lib/learn/`, pure apart from the store)

- `quiz-style.ts`: `quizStyle(size: number): StyleProfile` — one format section "Quiz"; slot pattern cycles
  MC, MC, TF, MC, SA (SA 2 points with lines answer space, others 1); `QUIZ_SIZES = [5, 10, 15]`.
- `outline.ts`: `libraryOutline(set: MaterialSet): Outline` — units in topic order, each with topics, each with slides
  `{ chunk_id, file, page, slide, label, title }`; `label` is "p. 12", "slide 3" or the file name; `title` is the
  chunk's first non-empty line without Markdown markers, at most 80 chars. Pure.
- `select.ts`: `narrowMaterials(set, chunkIds): Result<MaterialSet>` — only the chosen chunks; topics keep their
  chosen chunks (empty ones dropped), weight = chosen chunk count; unknown IDs → 400; none chosen → 400.
- `quiz.ts`:
  - `planQuiz(set, chunkIds, { size, version }): Result<{ style, materials, blueprint }>` — narrow, then
    `planExam(quizStyle(size), narrowed, { version, seed: hash(sorted chunk ids) })`. Too-thin errors pass through (422).
  - `writeQuiz(planned, avoid, deps): Result<WrittenExam>` — `writeExam` with the quiz style.
  - `quizView(exam, set)` → browser-safe view: per question number, type, points, `prompt_html`, options with
    `text_html`, sources (slide refs). Built from `Exam` only; it never takes the key.
  - `answersToReadings(exam, answers: Record<string, string>): Result<ReadingSet>` — choice answers must be one of
    the question's labels (else 400); empty/whitespace → blank; confidence 1; page null.
  - `gradeQuiz(exam, key, answers, deps): Result<GradeReport>` — `gradeAttempt` with no page images.
  - `resultView(exam, key, answers, report, set)` — per question: your answer, points/max, feedback, criteria,
    correct answer text, `solution_html`, sources.
- `store.ts`: `openLearnStore(dir)` with `addMaterial(name, mime, bytes)`, `removeMaterial(id)`, `inputs()`
  (`InputFile[]`), `library()`, `setOrganize(status)`, `saveMaterialSet / materialSet()`, `createQuiz(meta)`,
  `setQuizStatus`, `saveQuiz(id, exam, key)`, `quizExam(id)`, `quizKey(id)`, `addAttempt(id, attempt)`, `attempts(id)`.
  IDs are generated (`m<n>`, `q<n>`); paths never come from user input.

### Services (`lib/services/learn.ts`)

- `organize(store, deps)`: runs `ingestMaterials` over all materials and saves the set; status running → ready/failed.
  With no materials, removes the set and goes idle.
- `startQuiz(store, { chunk_ids, size }, deps)`: validates and plans synchronously (errors return right away), records
  the quiz as running, then writes it in the background; avoid texts = every earlier quiz's questions; version =
  earlier quizzes on the same chunk set + 1.
- `submitQuiz(store, id, answers, deps)`: grades, saves the attempt, returns the result view.
- A job left "running" by a process that died is shown as failed ("interrupted, try again") on the next read.

### Routes (`app/api/learn/…`, thin)

| Route | Does |
| --- | --- |
| `GET /api/learn` | library: materials, organize status, outline (when ready), quizzes |
| `POST /api/learn/materials` | multipart `files`; saves, starts organize in the background (`after`) |
| `DELETE /api/learn/materials/[id]` | removes the file, reorganizes |
| `GET /api/learn/materials/[id]` | the file's bytes (for the viewer) |
| `GET /api/learn/slides/[chunkId]` | the slide's text as HTML and where it is |
| `POST /api/learn/quizzes` | `{ chunk_ids, size }` → `{ id }` (202) or the plan error |
| `GET /api/learn/quizzes/[id]` | status, quiz view when ready, latest result if submitted |
| `POST /api/learn/quizzes/[id]/attempts` | `{ answers }` → result view |

### Screen (`/learn`)

One client page. Left: upload drop zone, materials list, outline with checkboxes (slide, topic, unit) and a
"Quiz me on N slides" bar with the size picker. Right: the slide viewer, or the quiz, or its results. Home page links
to `/learn`. Polls `GET /api/learn` every 2 s while a job runs.

```
┌ Materials ─────────────────┐ ┌ Lecture 5.pdf · p. 12 ───────────────────┐
│ [ Drop slides here ]       │ │  (PDF page)                               │
│ Lecture 5.pdf ✓   ✕        │ │                                           │
│ ▾ ☐ Lecture 5: Attention   │ │  Text the app read: …                     │
│   ▾ ☑ Self-attention       │ └───────────────────────────────────────────┘
│       ☑ p. 12 Scaled dot…  │
│       ☑ p. 13 Multi-head…  │
│ [Quiz me on 2 slides] [5▾] │
│ Quizzes: Self-attention v1 │
└────────────────────────────┘
```

## Builder's calls

- Markdown/LaTeX in the browser: `renderMarkdown` moves to `lib/render/markdown.ts` (re-exported from
  `exam-html.ts`), server-rendered to HTML; KaTeX CSS imported in the page.
- `gradeAttempt`'s `exam` input widens from `RenderedExam` to the fields it reads (type only).
- Upload limit 100 MB per file; accepted types are those `ingestMaterials` reads.
