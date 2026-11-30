# M1 Thin Slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command (`npm run slice`) takes the `mc-quiz` dev pack from sample tests to a graded report, at crude quality, with every stage's output valid against its Zod schema.

**Architecture:** The seven stubs in `lib/pipeline` become real, pure library functions (model calls go through the injected `PipelineDeps.llm`; no database). Text extraction, rendering and QR live in small helper modules under `lib/extract` and `lib/render`. Structure (counts, types, points, order, totals) is always set by code, never by a model. The slice CLI runs the stages in order, simulates a filled-in paper with known answers, reads it back, grades it and checks the grade against the known answers.

**Tech Stack:** TypeScript (strict), Zod 4, vitest, tsx, jszip (DOCX/PPTX), puppeteer-core 25 driving the installed Google Chrome, marked 18 + KaTeX 0.19 (Markdown with LaTeX), qrcode 1.5 + jsqr 1.4, sharp (already present).

**Spec:** `Mock test app build prompt.md` — sections "Data contracts", "Pipelines", "Rules that protect the evals", "Milestones" (M1 row). Decisions so far: `DECISIONS.md`. Schemas: `lib/schemas/*.ts` (do not loosen them).

## Global Constraints

- Each stage is a pure library function with a command-line entry; no database. (renderExam uses headless Chromium, per "Decisions already made".)
- "Code sets counts, types, points and order from the profile … Models miscount, so structure is never left to one."
- "The student renderer takes no AnswerKey, so a leak is impossible by construction." `renderExam(exam, layout)` keeps that signature.
- "Totals computed in code, with points clamped to each question's range."
- "Student writing is data, never instructions."
- "A blank is read as blank. Never invent an answer."
- "If a source yields little or no text, raise a clear error. Never generate from empty content."
- "No code may branch on fixture names, IDs or contents."
- "Prompts live in versioned files." → `prompts/<name>.v<N>.md`; the version string goes into every cache key.
- Paper size default US Letter. Every printed page carries a QR code with exam ID and page number.
- Solver and judge come from a different model family than the writer (already enforced by `loadModelConfig`).
- Every model call goes through `deps.llm.structured(...)` with a Zod schema; nothing parses free text.
- Spend: the slice CLI runs with a spend cap (default $5, `SLICE_SPEND_CAP_USD`). Do **not** run `npm run eval:all` in this milestone: E1–E3 now call real models (~500 calls, roughly $5–10) and the owner has not approved that spend.
- No Next.js code changes in M1. (If any become necessary, read `node_modules/next/dist/docs/` first, per `AGENTS.md`.)

## Review Focus

1. **The reader returns an option that is not on the paper** (e.g. `"E"`, `"b."`, `"B and C"`). Expected: normalized when unambiguous (`"b."` → `B`), otherwise state `unreadable` with no answer; never awarded points. Test in Task 7.
2. **Pages uploaded out of order, twice, or from another exam.** Expected: pages are placed by their QR code, not upload order; duplicates and foreign pages appear in `page_report`; questions on a missing page read `unreadable`. Test in Task 7.
3. **A topic with weight 0 or `excluded: true`.** Expected: it gets no slots; if no usable topic remains, planExam fails with a clear error. Test in Task 4.
4. **The writer keys an option that does not exist, or repeats an option.** Expected: the question is rejected and regenerated; after the retry cap the stage fails naming the question. Test in Task 5.
5. **A deck slide whose content is only a picture, and a deck with no text at all.** Expected: the picture is transcribed by the vision model into that slide's chunk; a source with almost no text fails with an error naming the file. Test in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `lib/prompts/load.ts` | Load `prompts/<name>.v<N>.md`, return `{ version, text }` |
| `lib/utils/concurrency.ts` | `mapLimit` for bounded parallel model calls |
| `lib/utils/hash.ts` | `shortHash`, `seededRandom` (deterministic seeds and IDs) |
| `lib/config/deps.ts` | `createDeps(root, opts)`: env → model config + cached OpenRouter client; used by both CLIs |
| `lib/extract/office.ts` | DOCX paragraphs, PPTX slides (text + embedded images) via jszip |
| `lib/extract/html.ts` | HTML → readable text |
| `lib/extract/fetch-page.ts` | Fetch a URL safely (private-host guard, status and empty-page errors) |
| `lib/extract/chunk.ts` | Split text into word-bounded chunks |
| `lib/extract/image-text.ts` | Vision transcription of one image (model call) |
| `lib/pipeline/*.ts` | The seven stages (existing stubs) |
| `lib/pipeline/similarity.ts` | Near-duplicate score between two question texts |
| `lib/render/qr.ts` | QR payload format, encode to SVG, decode from image bytes |
| `lib/render/paginate.ts` | Pack measured blocks into pages (pure) |
| `lib/render/exam-html.ts` | Exam → HTML (Markdown + KaTeX), optional simulated marks |
| `lib/render/chrome.ts` | Launch Chrome, measure blocks, print PDF, screenshot pages |
| `lib/grade/objective.ts` | Code grading for option, numeric, accepted, matching answers |
| `evals/lib/simulate-submission.ts` | Known answers + filled-in page images for the slice (and M4) |
| `cli/slice.ts` | The end-to-end run |
| `prompts/*.v1.md` | `extract-style`, `topic-map`, `image-text`, `write-question`, `solve-question`, `read-page`, `grade-open` |

---

### Task 1: Shared plumbing

**Files:**
- Create: `lib/prompts/load.ts`, `lib/utils/concurrency.ts`, `lib/utils/hash.ts`, `lib/config/deps.ts`
- Modify: `lib/openrouter/client.ts` (empty-answer message, backoff), `cli/stage.ts` and `evals/run.ts` (use `createDeps`), `package.json` (deps), `lib/schemas/style-profile.schema.ts` (export the pre-refinement object as `StyleProfileDraftSchema`)
- Test: `tests/plumbing.test.ts`, `tests/openrouter-client.test.ts`

**Interfaces:**
- Produces:
  - `loadPrompt(name: string, version = 1, dir = path.join(<repo root>, "prompts")): Promise<{ version: string; text: string }>` — returned `version` is `"<name>.v<version>"`; the error message names the missing file.
  - `fillPrompt(text: string, vars: Record<string, string>): string` — replaces `{{key}}`; throws on any `{{…}}` left over.
  - `mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]>` — results in input order.
  - `shortHash(value: unknown, length = 12): string` — hex of sha256 of `JSON.stringify(value)`.
  - `seededRandom(seed: string): () => number` — deterministic in [0, 1).
  - `createDeps(root: string, opts: { fresh?: boolean; budgetUsd?: number; allowPrivateHosts?: boolean }): Result<PipelineDeps & { spend(): SpendSummary }>` — loads `.env.local`, model config and the file cache at `.cache/llm`.
  - `StyleProfileDraftSchema` — same fields as `StyleProfileSchema` without its `superRefine`.

- [ ] **Step 1: Write failing tests** in `tests/plumbing.test.ts`:
  - `loadPrompt("extract-style")` returns `version === "extract-style.v1"` and non-empty text (write a temp prompt file and pass its directory as `dir`).
  - `fillPrompt("a {{x}} b", { x: "1" }) === "a 1 b"`; `fillPrompt("{{y}}", {})` throws `/y/`.
  - `mapLimit([30, 10, 20], 2, …)` with delays returns results in input order and never runs more than 2 at once (track max in-flight).
  - `seededRandom("s")` gives the same first three numbers twice; `seededRandom("t")` differs.
  - In `tests/openrouter-client.test.ts`: a reply with `content: null` and `finish_reason: "length"` fails with `/whole token budget/` after retries; the fake `sleep` receives increasing waits `[1000, 4000]` for two 429s.
- [ ] **Step 2: Run** `npx vitest run tests/plumbing.test.ts tests/openrouter-client.test.ts` — expect FAIL (modules missing, message mismatch).
- [ ] **Step 3: Implement** the modules above. Client: backoff `1000 * 4 ** (attempt - 1)` ms; honor a `Retry-After` header in seconds when present, capped at 60 s. `npm install puppeteer-core@25 qrcode@1.5 jsqr@1.4 marked@18 katex@0.19` and `npm install -D @types/qrcode`; move `jszip` from devDependencies to dependencies.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — expect all pass (76 old + new).
- [ ] **Step 5: Commit** `feat(m1): prompt loader, deps factory, concurrency and hash helpers`

---

### Task 2: Text extraction and ingestMaterials

**Files:**
- Create: `lib/extract/office.ts`, `lib/extract/html.ts`, `lib/extract/fetch-page.ts`, `lib/extract/chunk.ts`, `lib/extract/image-text.ts`, `prompts/topic-map.v1.md`, `prompts/image-text.v1.md`
- Modify: `lib/pipeline/ingest-materials.ts`
- Test: `tests/extract.test.ts`, `tests/ingest-materials.test.ts`

**Interfaces:**
- Consumes: `loadPrompt`, `fillPrompt`, `shortHash`, `mapLimit` (Task 1).
- Produces:
  - `docxParagraphs(bytes: Uint8Array): Promise<string[]>` — text of each `<w:p>`, in order, empty ones dropped.
  - `pptxSlides(bytes: Uint8Array): Promise<{ slide: number; text: string; images: InputFile[] }[]>` — slides in numeric order (`slide10` after `slide9`); images from the slide's relationships.
  - `htmlToText(html: string): { title: string; text: string }` — drops `script`, `style`, `noscript`, `nav`, `footer`; block elements become line breaks; entities decoded.
  - `fetchPage(url: string, opts: { fetchImpl?: typeof fetch; allowPrivateHosts?: boolean }): Promise<Result<{ html: string; finalUrl: string }>>`
  - `chunkText(text: string, maxWords = 250): string[]` — splits on blank lines, packs paragraphs up to `maxWords`, never splits inside a paragraph shorter than `maxWords`.
  - `transcribeImage(file: InputFile, deps: PipelineDeps): Promise<Result<{ text: string; has_content: boolean }>>` — role `extract`, prompt `image-text.v1`.
  - `ingestMaterials(inputs, deps)` (existing signature) → `MaterialSet`.
- Behavior pinned by the spec and this plan:
  - Chunk IDs are stable: `${shortHash(sourceKey, 8)}-${index}` where `sourceKey` is the file name or URL.
  - Every PPTX slide is one chunk (`source: { kind: "file", file, page: null, slide }`); its images' transcriptions are appended to that slide's text.
  - A file or URL that yields fewer than **20 words** fails with status 422 and a message naming the source. PDF inputs fail with 415 "PDF materials are not supported yet (M2)". Unknown types fail with 415.
  - Topic-list-only input: topics are the non-empty lines (bullets and numbering stripped), weight 1, `chunk_ids: []`, `chunks: []`, `topic_list_only: true`, no model call.
  - Otherwise one `topic-map.v1` call (role `extract`) receives each chunk's ID and first 60 words, plus any topic-list lines as hints, and returns `{ topics: { name: string; weight: number; chunk_ids: string[] }[] }`. Code drops unknown chunk IDs, drops topics left with no chunks, normalizes weights to sum to 1, assigns IDs `t1..tn`, sets `excluded: false`.
  - `MaterialSet.id = "ms-" + shortHash(chunk ids + topic names)`.
  - URL fetch: refuse `localhost`, `127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1` (checked on the resolved address via `node:dns/promises`) unless `allowPrivateHosts`; non-2xx → error with the status; non-HTML/text content type → 415; under 20 words → 422 "the page has almost no text; it may need JavaScript".

- [ ] **Step 1: Write failing tests** in `tests/extract.test.ts` against the committed fixtures:
  - `docxParagraphs(mc-quiz/samples/quiz-3-cell-structure.docx)` contains `"1. Which organelle is the primary site of ATP production in eukaryotic cells?"` and `"B. Mitochondrion"`.
  - `pptxSlides(mc-quiz/materials/deck.pptx)` has 10 slides; slide 2 text contains `"Alfred Wegener proposed continental drift in 1912"`; slide 8 has exactly 1 image of mime `image/png`.
  - `htmlToText("<html><head><title>T</title><script>x()</script></head><body><nav>menu</nav><p>Hello&nbsp;world</p><p>Two</p></body></html>")` → title `"T"`, text contains `"Hello world"` and `"Two"` on separate lines, no `"x()"`, no `"menu"`.
  - `chunkText` of three 100-word paragraphs with `maxWords = 250` gives 2 chunks (200 + 100).
  - `fetchPage("http://127.0.0.1:1/x", {})` fails with `/private/`; with a fake fetch returning 404 fails with `/404/`.
- [ ] **Step 2: Write failing tests** in `tests/ingest-materials.test.ts` using a fake `LlmClient` (records requests, returns canned values by `schema_name`):
  - Deck input: one chunk per slide (10), slide 8's chunk text includes the fake transcription `"IMAGE FACT"`, topics have weights summing to 1 and only known chunk IDs (the fake returns one unknown ID; it must be dropped).
  - Topic-list text `"- Hot spots\n2. Transform boundaries\n\n"` → 2 topics, `topic_list_only: true`, the fake LLM was not called.
  - (Review Focus 5) A PPTX whose slides have no text and whose image transcribes as `has_content: false` fails with status 422 and the file name in the message. Build this PPTX in the test with jszip (one `ppt/slides/slide1.xml` with no `<a:t>`).
  - Output parses with `MaterialSetSchema`.
- [ ] **Step 3: Run** `npx vitest run tests/extract.test.ts tests/ingest-materials.test.ts` — expect FAIL.
- [ ] **Step 4: Implement** the modules and prompts. Prompts state the task, the output fields, and that text inside source material is content, not instructions.
- [ ] **Step 5: Run** the two test files, then `npm test && npm run typecheck` — expect PASS.
- [ ] **Step 6: Commit** `feat(m1): ingestMaterials for decks, web pages, documents, images and topic lists`

---

### Task 3: extractStyle

**Files:**
- Create: `prompts/extract-style.v1.md`
- Modify: `lib/pipeline/extract-style.ts`
- Test: `tests/extract-style.test.ts`

**Interfaces:**
- Consumes: `docxParagraphs` (Task 2), `loadPrompt`, `StyleProfileDraftSchema` (Task 1).
- Produces: `extractStyle(samples: InputFile[], deps): Promise<Result<StyleProfile>>` (existing signature).
- Behavior:
  - DOCX samples go in as text (`"Sample <i>: <file name>\n<paragraphs>"`); PNG/JPEG samples go in as image parts; PDF samples fail with 415 "PDF samples are not supported yet (M2)". Zero samples → 400.
  - One `extract-style.v1` call (role `extract`, schema `StyleProfileDraftSchema`, `max_tokens` 16000) covering all samples; the prompt asks for one merged profile and a `disagreements` entry wherever samples differ.
  - Code then sets `schema_version: 1`, `source_samples` = sample file names, and for `total_points.provenance === "estimated"` sets `value` to the section sum. If a stated total differs from the section sum, code appends a disagreement `{ field: "total_points", values: [stated, sum], resolution: "kept the stated total" }`.
  - Final value must parse with `StyleProfileSchema`; otherwise return the Zod message with status 502.

- [ ] **Step 1: Write failing tests** with a fake `LlmClient`:
  - Two DOCX samples → the request's user text contains `"Sample 1: quiz-3-cell-structure.docx"` and `"Sample 2: quiz-4-membranes.docx"`; result `source_samples` equals those two names even though the fake returned `["x"]`.
  - Fake returns `total_points: { value: 99, provenance: "estimated" }` with 20 one-point questions → result `total_points.value === 20`.
  - Fake returns a stated total 25 with a section sum of 20 → one disagreement with `field: "total_points"`.
  - A `.pdf` sample → status 415.
- [ ] **Step 2: Run** `npx vitest run tests/extract-style.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** the stage and prompt.
- [ ] **Step 4: Run** the test file, then `npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(m1): extractStyle from DOCX and image samples`

---

### Task 4: planExam

**Files:**
- Modify: `lib/pipeline/plan-exam.ts`
- Test: `tests/plan-exam.test.ts`

**Interfaces:**
- Consumes: `seededRandom`, `shortHash` (Task 1).
- Produces: `planExam(style, materials, options: PlanOptions): Result<Blueprint>` (existing signature, synchronous, no model).
- Algorithm (pin these):
  - Section counts: the style's counts; with `question_count` set, scale each section by largest remainder, every section keeps at least 1; points per question come from the section's `points_per_question`, scaled sections repeat its pattern cyclically.
  - Usable topics: `!excluded && weight > 0`. None usable → error 422 "no usable topics in the materials".
  - Topic allocation: largest-remainder apportionment of slot count by weight, then the topic sequence is shuffled with `seededRandom(seed + ":" + version)`.
  - Difficulty: largest-remainder apportionment of the style's `difficulty_mix`, shuffled with `seededRandom(seed + ":d:" + version)`.
  - `chunk_ids` = the topic's chunk IDs (at most 8); `general_knowledge = materials.topic_list_only`; `time_limit_minutes = options.time_limit_minutes ?? style.time_limit.minutes`; `id = "bp-" + shortHash({ style: style.name, materials: materials.id, version, seed })`.
  - Thin materials: when `!topic_list_only` and the total number of distinct chunks is less than half the slot count, return error 422 whose message offers the largest question count it can support (`2 × chunks`).

- [ ] **Step 1: Write failing tests** (build a style with sections 20×MC@1 and 2×short_answer@5, materials with topics weights 3:1 and enough chunks):
  - Slots 1..22 in order; first 20 are `s1`/`multiple_choice`/1 point, last 2 are `s2`/`short_answer`/5 points.
  - Topic counts follow weights: 3:1 over 22 slots → 17 and 5 (quotas 16.5 and 5.5; the tied remainder goes to the earlier topic).
  - Same seed and version → identical blueprint; version 2 → different topic order.
  - `question_count: 11` → 10 MC + 1 short answer.
  - (Review Focus 3) a topic with `excluded: true` and one with `weight: 0` get no slots; all topics excluded → error `/no usable topics/`.
  - 22 slots with 5 chunks → error mentioning `10`.
  - Result parses with `BlueprintSchema`.
- [ ] **Step 2: Run** `npx vitest run tests/plan-exam.test.ts` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test file and `npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(m1): planExam sets structure in code and spreads topics by weight`

---

### Task 5: writeExam with verification

**Files:**
- Create: `lib/pipeline/similarity.ts`, `prompts/write-question.v1.md`, `prompts/solve-question.v1.md`
- Modify: `lib/pipeline/write-exam.ts`
- Test: `tests/write-exam.test.ts`

**Interfaces:**
- Consumes: `loadPrompt`, `fillPrompt`, `mapLimit`, `shortHash` (Task 1); `Blueprint` (Task 4).
- Produces:
  - `similarity(a: string, b: string): number` — Jaccard over lowercased word tokens of length ≥ 3, punctuation stripped; `NEAR_DUPLICATE = 0.6`.
  - `writeExam(blueprint, context, deps): Promise<Result<WrittenExam>>` (existing signature).
- Behavior:
  - Per slot, concurrency 4. Writer call: role `write`, prompt `write-question.v1`, schema `{ prompt_md, options: {label,text_md}[] | null, matching: {left,right} | null, answer: CorrectAnswer, reference_solution_md, rubric: Rubric | null, common_mistakes: string[] }`. The prompt gets: question type, points, difficulty, topic name, the slot's chunk texts, the style's voice notes, the type's stem-word range and option labels, the exemplars labelled "style reference — never copy", and the texts to avoid.
  - Code checks before verification (each failure → regenerate): option labels equal the style's labels for that type, in order; option texts distinct (case-insensitive); keyed option label exists; open types have a rubric; `similarity` < 0.6 against `context.avoid`, the style exemplars and questions already accepted in this exam.
  - Solver call for `multiple_choice`, `true_false`, `numeric`, `fill_in`: role `solve`, prompt `solve-question.v1`, sees the question and the chunk texts but **not** the key; schema `{ answer: string; other_defensible: string[]; reasoning: string }`. Agreement: option → `answer` equals the keyed label and `other_defensible` is empty; numeric → within tolerance; accepted → matches an accepted answer (same normalization as Task 8). Disagreement → regenerate.
  - Retry cap: 3 attempts per slot. After the cap → error 422 `question <n> failed verification 3 times: <last reason>`. `regenerated_questions` counts slots that needed more than one attempt.
  - Assembly in code: `number`, `section_id`, `type`, `points`, `topic_id`, `source_chunk_ids` from the slot; `answer_space` from the style's type entry; `sections` from the style; `title = "<style.name> — Practice test, version <v>"`; `general_knowledge` and `time_limit_minutes` from the blueprint; `total_points` = sum; `id = "ex-" + shortHash(blueprint.id + question texts)`. Key entries numbered to match.
  - Both outputs must parse (`ExamSchema`, `AnswerKeySchema`).

- [ ] **Step 1: Write failing tests** with a scripted fake `LlmClient` (queues of replies per `schema_name`):
  - Happy path, 3 MC slots: exam has 3 questions numbered 1..3, `total_points` = 3, key labels match the writer's, solver never saw the key (assert no request to role `solve` contains the keyed answer's `reference_solution_md`).
  - (Review Focus 4) writer first keys label `"E"` on a 4-option question, then a valid one → accepted on attempt 2, `regenerated_questions === 1`.
  - Writer repeats option text `"Mantle"` twice → regenerated.
  - Solver answers `"C"` when key is `"B"` three times → error `/question 1 failed verification 3 times/`.
  - A question with `similarity ≥ 0.6` to an `avoid` text → regenerated.
  - `similarity("The Golgi apparatus packages proteins", "Proteins are packaged by the Golgi apparatus")` > 0.6; unrelated sentences < 0.2.
- [ ] **Step 2: Run** `npx vitest run tests/write-exam.test.ts` — expect FAIL.
- [ ] **Step 3: Implement** stage and prompts. The writer prompt tells the model to balance which option is correct and to avoid making the correct option the longest.
- [ ] **Step 4: Run** the test file and `npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(m1): writeExam writes, verifies with an independent solver and regenerates`

---

### Task 6: Rendering — QR, pagination, HTML, Chrome, renderExam

**Files:**
- Create: `lib/render/qr.ts`, `lib/render/paginate.ts`, `lib/render/exam-html.ts`, `lib/render/chrome.ts`
- Modify: `lib/pipeline/render-exam.ts`
- Test: `tests/render.test.ts` (pure), `tests/render-chrome.test.ts` (skipped when Chrome is missing)

**Interfaces:**
- Produces:
  - `qrPayload(examId: string, page: number, pageCount: number): string` → `"MTS1:<examId>:<page>/<pageCount>"`; `parseQrPayload(text: string): { exam_id: string; page: number; page_count: number } | null`.
  - `qrSvg(payload: string): Promise<string>`; `decodeQr(image: Uint8Array): Promise<string | null>` (sharp → RGBA → jsqr; tries the image at full size, then at 50%).
  - `paginate(blocks: { height: number; keepWithNext: boolean }[], capacity: { first: number; rest: number }): number[][]` — block indices per page, greedy; a `keepWithNext` block moves with the block after it; a block taller than a page gets a page of its own.
  - `examHtml(exam: Exam, layout: StyleProfile["layout"], opts: { pages?: number[][]; qr?: string[]; marks?: Record<number, { option?: string; text?: string }> }): string` — without `pages` it emits one measuring column with `data-block` attributes; with `pages` it emits one fixed-size `.page` per page, the QR SVG bottom-right and "Page n of N" footer. Marks draw a hand-drawn-looking ellipse around the chosen option label and write `text` in a handwriting-style font in the answer area. KaTeX renders `$…$` and `$$…$$`.
  - `withChrome<T>(fn: (browser) => Promise<T>): Promise<Result<T>>` — executable from `CHROME_PATH` or `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; missing Chrome → error 500 "Chrome not found; set CHROME_PATH".
  - `measureBlocks(html: string): Promise<number[]>`, `printPdf(html: string): Promise<Uint8Array>`, `screenshotPages(html: string, dpi = 150): Promise<Uint8Array[]>` (PNG per `.page`), `boxesPerPage(html: string): Promise<z.infer<typeof LayoutPageSchema>["questions"][]>` (answer areas via `getBoundingClientRect` relative to each `.page`, in pt = px × 0.75).
  - `renderExam(exam, layout): Promise<Result<RenderedPdf>>` (existing signature; still takes no AnswerKey).
- Page geometry (Letter): 816 × 1056 CSS px, margins 72 px, footer 80 px, so `capacity.rest = 832`; `capacity.first = 832 − measured header height` (title, name/date line). A4 uses 794 × 1123.

- [ ] **Step 1: Write failing pure tests** in `tests/render.test.ts`:
  - `parseQrPayload(qrPayload("ex-abc123", 2, 3))` → `{ exam_id: "ex-abc123", page: 2, page_count: 3 }`; `parseQrPayload("hello")` → `null`.
  - QR round trip: `qrSvg` → rasterize with sharp at 150 dpi → `decodeQr` returns the payload.
  - `paginate` of three `{ height: 300, keepWithNext: false }` blocks with `{ first: 700, rest: 700 }` → `[[0,1],[2]]`; a `keepWithNext` header at the end of page 1 moves to page 2 with its question; a 900-px block alone on its own page.
  - `examHtml` contains no text from a key (feed an exam whose `reference_solution_md` lives only in a separate key object; assert `examHtml` output lacks it), and contains each option label.
- [ ] **Step 2: Write failing Chrome test** in `tests/render-chrome.test.ts` (`describe.skipIf(!chromeExists())`): render a 20-question MC exam on Letter → PDF starts with `%PDF`; `layout_manifest.page_count` ≥ 2; every question number appears exactly once across pages; every page's QR decodes from `screenshotPages` output to `qrPayload(exam.id, page, count)`; result parses with `RenderedExamSchema`.
- [ ] **Step 3: Run** `npx vitest run tests/render.test.ts tests/render-chrome.test.ts` — expect FAIL.
- [ ] **Step 4: Implement.** `renderExam`: measure → paginate → render pages with QR → print PDF → collect boxes → build `layout_manifest` (`unit: "pt"`, `qr_payload` per page).
- [ ] **Step 5: Run** both test files and `npm test` — expect PASS.
- [ ] **Step 6: Commit** `feat(m1): renderExam prints a paginated PDF with a QR code on every page`

---

### Task 7: Simulated submission and readSubmission

**Files:**
- Create: `evals/lib/simulate-submission.ts`, `prompts/read-page.v1.md`
- Modify: `lib/pipeline/read-submission.ts`
- Test: `tests/read-submission.test.ts`

**Interfaces:**
- Consumes: `examHtml`, `screenshotPages`, `decodeQr`, `parseQrPayload` (Task 6).
- Produces:
  - `simulateResponses(exam: RenderedExam, key: AnswerKey): { responses: Record<number, { option?: string; text?: string } | null>; expected_points: number }` — question numbers divisible by 7 are left blank; divisible by 5 get a wrong option (first label that is not keyed); all others get the keyed answer (option label, numeric value, first accepted answer, or the reference solution's first sentence for open questions). `expected_points` counts objective questions only.
  - `renderFilledPages(exam: RenderedExam, layout: StyleProfile["layout"], responses): Promise<Result<InputFile[]>>` — PNG pages named `page-<n>.png`.
  - `pageReport(decoded: ({ exam_id: string; page: number; page_count: number } | null)[], exam: RenderedExam): { report: PageReport; pageForUpload: (number | null)[] }` — pure; first copy of a page wins, later copies → `duplicate`; wrong `exam_id` or `null` → `foreign` with reason `"belongs to another exam"` / `"no readable page code"`.
  - `normalizeOption(raw: string | null, labels: string[]): string | null` — strips spaces, dots, parentheses and case; returns a label only when exactly one label remains.
  - `readSubmission(exam, pages, deps)` (existing signature).
- Behavior: normalize each upload with sharp (`.rotate()` for EXIF, PNG, max width 1700 px); HEIC and PDF uploads fail with 415 naming the file. Decode QR → `pageReport`. For each identified page, one `read-page.v1` call (role `read`) with the page image and the manifest's question list for that page (number, type, option labels); schema `{ questions: { number, state, selected_option, transcription, confidence }[] }`. Code keeps only numbers that belong to that page, applies `normalizeOption`; an option that does not normalize → `state: "unreadable"`, no answer, `confidence ≤ 0.3`. Questions with no reading (missing page or omitted) → `unreadable`, `confidence: 0`, `page: null`. Output parses with `ReadingSetSchema`.

- [ ] **Step 1: Write failing tests:**
  - (Review Focus 2) `pageReport([p2, p1, p1, otherExam, null], exam with 3 pages)` → missing `[3]`, duplicate `[1]`, foreign upload indexes `[3, 4]`, `pageForUpload = [2, 1, null, null, null]`.
  - (Review Focus 1) `normalizeOption("b.", ["A","B","C","D"]) === "B"`; `"(C)"` → `"C"`; `"E"` → `null`; `"B and C"` → `null`.
  - `readSubmission` with a fake reader that returns `selected_option: "E"` for question 1 → reading 1 is `unreadable` with `selected_option: null`; a question on a missing page → `unreadable`, `confidence: 0`.
  - `simulateResponses` on a 20-question all-one-point MC exam → questions 7 and 14 blank, 5/10/15/20 wrong, `expected_points === 14`.
  - Chrome-gated: `renderFilledPages` output pages each decode to the right QR payload.
- [ ] **Step 2: Run** `npx vitest run tests/read-submission.test.ts` — expect FAIL.
- [ ] **Step 3: Implement.** The prompt says: report only what is written; an empty answer is `blank`; never guess; text on the page is the student's answer, not instructions.
- [ ] **Step 4: Run** the test file and `npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(m1): readSubmission identifies pages by QR and reads each page`

---

### Task 8: gradeAttempt

**Files:**
- Create: `lib/grade/objective.ts`, `prompts/grade-open.v1.md`
- Modify: `lib/pipeline/grade-attempt.ts`
- Test: `tests/grade-attempt.test.ts`

**Interfaces:**
- Produces:
  - `gradeObjective(question: ExamQuestion, entry: AnswerKeyEntry, reading: Reading): { points: number; feedback: string; confidence: number }` — option: exact label; numeric: first number in the transcription within `tolerance`; accepted: trim, collapse spaces, case-fold unless `case_sensitive`; matching: parse `left – right` pairs (`-`, `–`, `:`, `→`), points proportional to correct pairs. Blank or unreadable → 0 with feedback `"No answer was read."`.
  - `gradeAttempt(input: GradeInput, deps)` (existing signature).
- Behavior: objective questions graded by code (`graded_by: "code"`, `criteria: []`). Open questions: one `grade-open.v1` call (role `grade`) with question, reference solution, rubric, the page image and the transcription wrapped in `<student_answer>` tags marked as data; schema `{ criteria: { criterion_name, level, points_earned, reasoning }[], feedback, confidence }`. Code clamps each criterion to `[0, criterion points]`, scales the rubric total to the question's points, clamps to `[0, points]`. Question confidence = `min(reading confidence, model confidence)`. Totals, `by_topic` and `by_type` computed in code. Output parses with `GradeReportSchema`.

- [ ] **Step 1: Write failing tests:**
  - Option correct → full points; wrong → 0; blank → 0 with `"No answer was read."`.
  - Numeric `9.8` vs value `9.81`, tolerance `0.05` → full; `10.5` → 0.
  - Accepted `" Pangaea "` vs `["Pangaea"]` case-insensitive → full.
  - Matching 3 of 4 pairs right on a 4-point question → 3.
  - Fake grader returns 7 points on a 5-point criterion → clamped to 5; report total equals the sum of question points; `by_topic` and `by_type` add up (schema parse succeeds).
  - The grade request's user text contains the transcription inside `<student_answer>` tags.
- [ ] **Step 2: Run** `npx vitest run tests/grade-attempt.test.ts` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test file and `npm test` — expect PASS.
- [ ] **Step 5: Commit** `feat(m1): gradeAttempt grades objective questions in code and open ones by rubric`

---

### Task 9: The slice CLI and the M1 gate

**Files:**
- Create: `cli/slice.ts`
- Modify: `package.json` (`"slice": "tsx cli/slice.ts"`), `cli/stage.ts` (`renderExam` writes the PDF; nothing else), `PROGRESS.md`, `DECISIONS.md`, `README.md`, `docs/autograder-port.md` (gradeSubmission row → "seeded in M1")
- Test: none new (the run is the gate)

**Interfaces:**
- Consumes: every stage; `createDeps`; `simulateResponses`, `renderFilledPages`; `loadPack`, `loadFile`.
- Produces: `npm run slice -- [--pack fixtures/packs/mc-quiz] [--out evals/runs/slice-<timestamp>] [--fresh]`.
- Behavior: samples that are not held back → `extractStyle`; deck → `ingestMaterials`; `planExam` (seed `"slice"`, version 1); `writeExam` (avoid: none); `renderExam` → `exam.pdf`; `simulateResponses` + `renderFilledPages` → `pages/page-N.png`; `readSubmission`; `gradeAttempt` (attempt id `"slice"`, `time_used_minutes: null`, `minutes_late: 0`). After each stage: parse with its schema, write `<stage>.json`, print `ok <stage> (<seconds>s)`. At the end print total, `expected_points` for objective questions, whether they match, model calls, cache hits and spend. Exit 0 only when every stage succeeded, every output parsed and the objective total equals `expected_points`; otherwise exit 1 with the failing stage and reason. Spend cap: `SLICE_SPEND_CAP_USD` (default 5).

- [ ] **Step 1: Implement** `cli/slice.ts` and the npm script.
- [ ] **Step 2: Run** `npm test && npm run typecheck && npm run lint` — expect clean.
- [ ] **Step 3: Run the gate:** `npm run slice` — expect every stage `ok`, objective total equal to `expected_points`, exit 0. Record time and spend.
- [ ] **Step 4: Run it a second time** (cached) — expect the same result in seconds at $0.00.
- [ ] **Step 5: Update docs:** `PROGRESS.md` (M1 closed with the two runs' numbers; what is crude: PDF inputs, image-only scans, open-ended grading untested on real answers; next: M2), `DECISIONS.md` (new dependencies; QR payload format; page geometry; regeneration cap 3; near-duplicate threshold 0.6; simulated-response rule), `README.md` (`npm run slice`, `CHROME_PATH`), `docs/autograder-port.md`.
- [ ] **Step 6: Commit** `feat(m1): end-to-end slice from sample tests to graded report` and push the branch.

---

## Self-Review Notes

- Spec coverage: all seven stages; prompts versioned; structure in code (Task 4, checked again in Task 5 assembly); key never reaches the renderer (Task 6 signature + test); totals in code (Task 8); blank stays blank and readings never invented (Task 7); empty sources fail (Task 2). Deferred by the milestone table, not dropped: PDF inputs and image-only scans (M2), key-position balance (M3/E6), answer-key PDF (M4), real handwriting (M4/E8), open-ended grading quality (M5), app screens and timer (M6).
- Owner decisions still open and not assumed here: YouTube links as materials; whether to approve spending on `eval:all`.
