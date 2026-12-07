# Hosted App (accounts, storage, worker) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Anyone can sign up, create a course by uploading their past exams and lecture files, make mocks, sit them with the timer, upload photos from a phone and get the graded report — on the web, private to their account.

**Architecture:** (owner's choice 2026-12-05: "Vercel + a small worker") Vercel serves the Next.js app. Supabase holds accounts (Auth), data (Postgres with row-level security) and files (private Storage bucket). One always-on worker (Docker image with Chrome, on Railway or Fly.io) claims queued jobs from Postgres, mirrors the course's files into a temp folder, runs the existing `lib/study` commands unchanged, writes progress lines to the job row, and uploads the outputs back. The local app (`npm run app`) keeps working on folders; the screens read through one loader interface with a folder implementation and a Supabase implementation.

**Tech Stack:** Next.js 16, @supabase/ssr + supabase-js (already dependencies), Postgres migrations under `supabase/migrations/`, Docker (node + Chrome) for the worker, vitest.

**Spec:** "Mock test app build prompt.md" — Users (Supabase Auth, RLS, private storage, delete my data), Long jobs (background, saved progress, retries, resume), M6. Payments are out of scope for v1 (owner: Stripe after going live).

## Global Constraints
- Every table has RLS on; a user reads and writes only rows with `user_id = auth.uid()`. The worker uses the service key server-side only; the service key never reaches the browser or a client bundle.
- Storage bucket `courses` is private; object paths start with `<user_id>/`; storage policies enforce the prefix.
- No model call without the user pressing a paid button; each job records spend; a per-user spend cap (env `USER_SPEND_CAP_USD`, default 5) is enforced by the worker before and during a job.
- The CLI and the local app keep working unchanged; existing tests stay green.
- Never read or print `.env.local`; never commit `ex/`, `owner_inputs/` or keys. Tests never call Supabase or a model: use a fake loader/queue and tests/helpers/fake-llm.ts.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. One user can never read another user's course, files, jobs or reports (RLS and storage policies, and every server route that uses the service key checks ownership).
2. A worker crash or redeploy mid-job leaves the job resumable: it is retried, paid answers are served from the call cache, and it never runs twice at once.
3. A user cannot exceed their spend cap by starting several jobs.
4. Uploaded file names and types cannot escape the user's storage prefix or the worker's temp folder.
5. Deleting one's data removes rows, storage objects and cached files for that user only.

---

### Task H1: Database schema, RLS and storage policies
Files: `supabase/migrations/0001_app.sql`, `tests/supabase-schema.test.ts` (static checks of the SQL: every table has RLS enabled and an owner policy), `docs/hosting.md` (how to apply migrations).
Tables: `courses(id, user_id, name, created_at)`, `jobs(id, user_id, course_id, kind, status queued|running|done|failed|stopped, attempts, lines jsonb, error, spent_usd, cap_usd, input jsonb, claimed_by, heartbeat_at, created_at, finished_at)`, `attempts(course_id, mock_n, user_id, started_at, deadline, extra_time, time_up_at)`, `spend(user_id, total_usd)`, `llm_cache(key primary, response jsonb, created_at)` (service-only). SQL function `claim_job(worker text)` using `FOR UPDATE SKIP LOCKED`, and `heartbeat(job id)`; stale running jobs (no heartbeat 2 min) go back to queued up to 3 attempts.
Course files live in Storage at `<user_id>/<course_id>/…` with the same layout as a local course folder (inputs at the top, `study/` outputs).

### Task H2: Course store interface (folder and Supabase)
Files: `lib/app/store/types.ts` (`CourseStore`: listCourses, courseOverview, mockFiles, readJson, putUpload, listUploads, removeUpload, attempt store, jobs: start/status/current), `lib/app/store/folder.ts` (wraps U1–U6 functions), `lib/app/store/supabase.ts`, tests with a fake Supabase client. Screens and routes switch to `CourseStore` chosen by env (`STUDY_MODE=local|hosted`).

### Task H3: Auth
Supabase Auth with email magic link (and Google if configured): `app/login`, `app/auth/callback`, session refresh per Next 16 docs (proxy.ts), a signed-in layout; hosted mode requires a session for every page and API route; local mode keeps the LAN gate. Tests: unauthenticated hosted requests are redirected/401; a session's user id scopes every store call.

### Task H4: New course from the browser
Upload past exams and lecture files (and links) to Storage under the user's prefix; file type and size checks; "Read my course" starts a prep job. Course rename/delete.

### Task H5: Worker
`worker/index.ts` + `worker/Dockerfile` (node, Chrome, fonts): loop claim_job → mirror `<user>/<course>` to a temp dir → run prep/exam/read/grade via lib/study with deps whose call cache is the `llm_cache` table (or a mounted volume) → stream lines and spend to the job row with heartbeats → upload changed files back → mark done/failed. Enforces the per-user cap. Tests with a fake queue and a fake storage.

### Task H6: Delete my data; account page
Removes the user's rows, storage objects and their cache entries; confirmation step. Shows spend so far.

### Task H7: Deploy
`vercel.json` if needed, env var list, `docs/hosting.md` (Supabase project setup, migrations, bucket, Vercel env, worker deploy on Railway or Fly), smoke test script against a deployed URL. Owner provides Vercel and worker-host access.
