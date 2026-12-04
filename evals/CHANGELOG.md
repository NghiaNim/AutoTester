# Eval changelog

Every change to an eval, fixture or pass bar, with the reason. Bars are never lowered to make a run pass.

| Date | Change | Reason |
| --- | --- | --- |
| 2026-11-12 | Created the runner, E1 to E3 scoring, and E4 to E13 plus R1 to R5 as registered definitions with the bars from the build prompt. | M0. |
| 2026-11-12 | Created dev packs `mc-quiz` and `worked-midterm`, and `fixtures/bad-sources`. All synthetic. | M0. No owner inputs were supplied. |
| 2026-12-03 | Style gold files migrated to schema v2 (mechanical; same counts, points and types). E2's section order now lists type runs per section; E3 compares slot by slot. No bar changed. | Study MVP task 1: style v2 describes any exam structure. |
| 2026-12-03 | E1 gains two input types, PDF lecture deck (`pdf_deck`) and scanned PDF deck (`scanned_pdf`), each held to the same bar as the others: at least 95% of planted facts found, per type. `mc-quiz` and `worked-midterm` gain `materials/deck.pdf` (same slides as the PPTX; the picture-only facts are embedded as pictures) and `materials/deck-scanned.pdf` (every page a ~150 dpi image, no text layer), built by `npm run fixtures:pdf-decks` so the DOCX/PPTX/LaTeX bytes stay as they were. | Study MVP task 7a: the MVP's inputs are PDFs, so they are measured. No bar lowered. |
| 2026-12-03 | Pack format: `split` may be `owner`; `deck`, `web` and `topic_list` may be null (a pack with a null form is skipped for that form); new `pdf_deck` and `scanned_pdf` fields; `MATERIAL_FORMS` gains `pdf_deck`. Owner packs (`owner_inputs/packs/*`, git-ignored) need no planted facts or `topics.json`. | Study MVP task 7a: the owner's course has PDF decks only. |
| 2026-12-03 | Owner packs join E2 and E3 only (E1 skips them: no planted facts). Added the owner pack `cme295`: gold `style.json` with 4 topic sections of 8 multiple-choice then 2 short-answer questions with parts, 100 points, 90 minutes, per-section numbering, part points with the question. The pack and its gold are git-ignored and not committed. | Study MVP task 7a: measure style extraction and structure on the owner's real exam format. Gold written from the primary exam, confirmed by the owner 2026-12-03. |
| 2026-12-03 | Runner flags `--owner`, `--pack <id,id>` and `--form <form>`. Any of them makes the run filtered: no history or scoreboard write, even with `--all`. | Study MVP task 7a: a partial run must not look like a full gate run. |
| 2026-12-03 | extract-style v3 defines short_answer vs worked_problem by what the exam asks for; no bar changed | Study MVP checkpoint: free-form slots drifted between the two types across runs of the same course. |
