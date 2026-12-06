# Local Study App (screens over the course folder) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner sees and uses their course through screens instead of `npm run study`: courses, a course's style and topics, mocks, sitting a mock with the timer, uploading photos from a phone with a page checklist, confirming unsure readings, and the graded report.

**Architecture:** The Next.js app (App Router) runs locally (`npm run app`) and works directly on the same course folders the CLI uses — no login, no database. Server components read the course folder; route handlers run actions. Paid steps (prep, make a mock, read, grade) run as in-process background jobs whose progress is saved in the course folder, so a page reload shows where a job is. The same library functions the CLI calls do the work; the CLI keeps working unchanged. Supabase accounts (M6) come later; the screens are written against small store/loader functions so that move swaps storage, not screens.

**Tech Stack:** Next.js 16 App Router, React 19, Tailwind 4, Zod 4, vitest 4, puppeteer-core (screenshots/smoke), existing lib/study, lib/timer, lib/pipeline.

**Spec:** `Mock test app build prompt.md` — "The product" (five steps), "The app around them" (Timer, Screens), Decisions (Submission phone-first, Long jobs, Timer: server owns the clock, no pause, extra-time multiplier). Owner's request 2026-12-05: "focus on building the screen for it" (their current course example); sitting path first.

## Design (controller's calls; the owner may overrule any)

- **Approaches considered.** (A, chosen) local app over the course folder: works today on the owner's course, no keys; (B) the spec's Supabase app (M6): blocked on the owner's keys, much more work before anything is visible; (C) a static HTML dashboard: no timer or upload. A's screens move to B later.
- **Course root.** `STUDY_ROOT` (env or `.env.local`), default `ex` under the repo; every direct subfolder is a course. A course id in URLs is the folder name, URL-encoded; any id that resolves outside STUDY_ROOT is refused (404).
- **Phone access.** `npm run app` serves on the LAN. Requests not from localhost must carry an access token (random, created on first start, saved in `.cache/app-token`, git-ignored); the submit page shows a QR code of `http://<LAN IP>:<port>/…?t=<token>`, which sets a cookie. Without the token a LAN request gets 403. Localhost needs no token.
- **Jobs.** One job at a time per course, in the server process. Progress lines, status (running / done / failed / stopped) and spend go to `study/jobs/<job id>.json`. After a server restart a job file still marked running shows as "stopped — run it again; answers already paid for are cached". The page polls `/api/jobs/<id>` every 2 s.
- **Money.** Every paid button states it costs money and shows the cap (`STUDY_SPEND_CAP_USD`, `readSpendCap`); a finished job shows "spent $x of $cap". No paid call runs without a button press.
- **Timer.** `study/mock-<n>/attempt.json` holds the Attempt (lib/timer). Start asks for nothing but an optional extra-time factor (1, 1.25, 1.5, 2). No pause. Remaining time = server deadline − (client clock + offset from `/api/time`), recomputed from timestamps every 250 ms, never counted ticks. Warnings at half time, ten and five minutes (banner + one beep), each shown once per page load. At zero the page calls `/api/…/time-up`; the store marks time up exactly once. Screen kept awake with the Wake Lock API where available.
- **Key hidden until submission.** The key PDF link appears only after the mock has been graded.
- **Reading review.** After reading, any reading that is unreadable or below `LOW_CONFIDENCE` is listed with its page photo cropped to the answer box (from layout_manifest answer_boxes), editable (option buttons for multiple choice, text box otherwise). Confirming saves `study/mock-<n>/readings.json` as an owner edit (the CLI's `grade` already respects an owner-edited readings.json), then Grade runs.
- **Look.** Plain, readable, phone-first on the submit and sit screens; Tailwind only; no component library.

## Global Constraints

- No model call without the owner pressing a button that says it costs money; tests use the scripted fake (tests/helpers/fake-llm.ts) or no LLM at all.
- The CLI's behaviour and outputs stay as they are; existing tests stay green unmodified unless a task says otherwise.
- Never read or print `.env.local`. Never commit anything under `ex/` or `owner_inputs/`. Tests use temp course folders (tests/helpers/study-course.ts), never the owner's.
- No code may branch on a course name, file name or fixture contents.
- Paths from URLs are validated against STUDY_ROOT; uploads are written only inside `study/mock-<n>/uploads/`.
- Commit messages end with the two trailer lines (Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>, Claude-Session: https://claude.ai/code/session_017XmC22259i2qqhBYYFMpY8).

## Review Focus

1. A course folder or mock id in a URL that tries to escape STUDY_ROOT (`..`, encoded slashes, symlinks) is refused.
2. A phone on the LAN without the token cannot read course files or start jobs.
3. Reloading the sit page mid-test, or opening it on a second device, shows the same remaining time (within 1 s) and never restarts the clock.
4. Pressing a paid button twice, or starting a second job on the same course, does not run two jobs.
5. Photos with a missing, duplicate or foreign page show that in the checklist before anything is read or paid for.

---

### Task U1: Course data, attempt store and access

**Files:** Create `lib/app/courses.ts`, `lib/app/attempt-store.ts`, `lib/app/access.ts`, `tests/app-courses.test.ts`, `tests/app-attempt-store.test.ts`, `tests/app-access.test.ts`.

**Interfaces (produces):**
- `studyRoot(env, cwd): string`; `courseDir(root, id): string | null` (null outside root or missing).
- `listCourses(root): Promise<CourseSummary[]>` with `{ id, prepared: boolean, mocks: number, last_result: { mock: number; total: number; max: number } | null }`.
- `courseOverview(dir): Promise<Result<{ style: StyleProfile; topics: { id; title; weight? }[]; mocks: MockSummary[] }>>`; `MockSummary = { n, status: "ready" | "sitting" | "time_up" | "submitted" | "read" | "graded", minutes, total_points, result: {total,max} | null, has_key_pdf: boolean }` (status from files: exam.json, attempt.json, uploads/, readings.json, grade.json).
- `FileAttemptStore(mockDir)` implementing `AttemptStore` (lib/timer/store.ts) on `attempt.json`, with `setTimeUpOnce` atomic within the process (a promise-chain mutex per file).
- `accessToken(root): Promise<string>`; `allowed(req: { host, remoteAddress, cookie, query }): boolean` — localhost always; otherwise the token in query or cookie.

- [ ] Tests first: "a course id with .. or an encoded slash is refused"; "listCourses reports prepared and mock counts from files"; "mock status follows the files present"; "two concurrent markTimeUp calls on the file store give exactly one true" (with lib/timer markTimeUp); "an attempt survives a new store instance (reload)"; "a LAN request without the token is refused, with it allowed; localhost always allowed".
- [ ] Implement, green, commit `feat(app): course data, file-backed attempt store and LAN access token`.

### Task U2: Read and grade as separate steps

**Files:** Modify `lib/study/commands.ts`, `tests/study-commands.test.ts` (add tests only).

**Interfaces:** `readMock(courseDir, n, uploads: string[], io): Promise<Result<{ readings: ReadingSet; page_report }>>` (reads, writes `mock-<n>/readings.json` via writeGenerated) and `gradeMock(courseDir, n, io): Promise<Result<{ total; max; report }>>` (grades from readings.json and the saved uploads; writes grade.json, report.html, key). `grade(...)` becomes `readMock` (unless readings.json is owner-edited) then `gradeMock`, with unchanged CLI output and files. `checkPages(courseDir, n, uploads): Promise<Result<PageReport>>` — free (QR only, no model): which uploads are which page, missing, duplicate, foreign. `saveConfirmedReadings(courseDir, n, readings)` writes readings.json as an owner edit (validated with ReadingSetSchema).

- [ ] Tests first: "grade still reads then grades (existing tests unchanged)"; "readMock then gradeMock gives the same report as grade"; "confirmed readings are used by gradeMock without reading again"; "checkPages finds a missing and a duplicate page without a model call" (fake LLM records zero calls).
- [ ] Implement, green, commit `refactor(study): read and grade as separate steps; free page check; confirmed readings`.

### Task U3: Background jobs

**Files:** Create `lib/app/jobs.ts`, `tests/app-jobs.test.ts`.

**Interfaces:** `startJob(courseDir, kind: "prep" | "exam" | "read" | "grade", run: (io: StudyIo) => Promise<Result<unknown>>): Result<{ id }>` — refuses (409) while another job on the course is running; persists `study/jobs/<id>.json` `{ id, kind, status, started_at, finished_at, lines[], error, spent_usd, cap_usd }` as it goes; `jobStatus(courseDir, id)`; `currentJob(courseDir)`; a job file still "running" with no live job in this process reads as "stopped". Deps come from `createDeps(root, { budgetUsd: readSpendCap })` per job, injectable for tests.

- [ ] Tests first: "a second job on the same course is refused while one runs"; "progress lines and spend are saved as the job runs"; "a job left running by a previous process reads as stopped"; "a failed job keeps its error".
- [ ] Implement, green, commit `feat(app): background jobs with saved progress`.

### Task U4: Courses and course screens

**Files:** Create `app/page.tsx` (replace placeholder), `app/c/[course]/page.tsx`, `app/api/jobs/...` and action route handlers for prep and make-mock, `components/` as needed, `tests/app-routes.test.ts` (route handlers called directly).

**Screens:** Courses list (prepared, mocks, last result; empty state explains STUDY_ROOT). Course page: style summary (sections, question types with counts and points, time limit, paper), topics, mocks list with status and result, buttons "Read my course" (prep; paid) when not prepared and "Make the next mock" (paid; optional questions/minutes) — each shows the cap; running job panel with live lines.

- [ ] Tests first (handlers): "make-mock starts a job and a second press is refused"; "course page data for an unprepared course offers prep only"; screenshot smoke (Chrome) of both pages on a temp course renders without errors.
- [ ] Implement, green, commit `feat(app): courses and course screens`.

### Task U5: Mock page and the sit screen

**Files:** `app/c/[course]/m/[n]/page.tsx`, `app/c/[course]/m/[n]/sit/page.tsx`, `app/api/time/route.ts`, start/time-up route handlers, a client timer component, tests.

**Screens:** Mock page: download exam PDF, score sheet (free), Start (extra-time factor select), status. Sit: big remaining time, warnings, time's up once, wake lock, "I'm done — submit pages" link; reload or second device shows the same time.

- [ ] Tests first: "start creates one attempt; pressing again returns the same attempt (no restart)"; "remaining time after reload is the same within 1 s (injected clock)"; "time-up endpoint marks time up once under concurrent calls"; the client countdown is computed from timestamps (unit test of the pure function with an offset).
- [ ] Implement, green, commit `feat(app): mock page and timed sit screen`.

### Task U6: Submit, review and report

**Files:** `app/c/[course]/m/[n]/submit/page.tsx` (phone-first), `review/page.tsx`, `report/page.tsx`, upload / check-pages / read / confirm / grade route handlers, tests. Depends on Task 10's `identifyPages` only through U2's `checkPages`.

**Screens:** Submit: take or choose photos (JPEG, PNG, HEIC, or a PDF), shown as a list; upload stamps minutes late; the free page checklist (found / missing / duplicate / from another test) updates after each upload; remove a photo; "Read my answers" (paid). QR code + link for opening the page on a phone. Review: unsure readings with the cropped answer area, editable, "Confirm and grade" (paid). Report: the report HTML, total, key PDF link.

- [ ] Tests first: "an upload outside uploads/ is impossible (name sanitised)"; "the checklist shows a missing page before any paid step"; "confirm saves an owner-edited readings.json and grade uses it"; "the key link is absent before grading and present after".
- [ ] Implement, green, commit `feat(app): phone upload with page checklist, reading review and report`.

### Task U7: Run it, docs, review

- `package.json` `"app": "next dev -H 0.0.0.0"`; README "Use the app" (start, open on phone, what costs money); DECISIONS rows for the design calls; PROGRESS.
- Controller runs the app on the owner's course folder and screenshots each free screen (no paid button pressed) for the owner.
- Final whole-branch review (opus), fix wave, regression suite.
