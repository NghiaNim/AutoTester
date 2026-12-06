# Hosting setup

Vercel serves the site; Supabase holds Auth, Postgres and private Storage; a worker runs long jobs.

## Apply the database migration

Migration: `supabase/migrations/0001_app.sql` (tables, row-level security, job queue functions, the private `courses` storage bucket and its policies). Apply it once to a fresh Supabase project, either way:

- Dashboard: open SQL Editor, paste the file, run.
- CLI: `supabase link --project-ref <ref>` then `supabase db push`.

## Storage

The migration creates the bucket `courses` as private. Files live at `<user_id>/<course_id>/...`; policies let a user touch only paths starting with their own user id. Check in the dashboard that the bucket is not marked public.

## Environment variables (names only; never commit values)

| Name | Where | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel, worker | project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel | browser-safe key |
| `SUPABASE_KEY` | Vercel (server only), worker | service key; never exposed to the browser |
| `OPENROUTER_KEY` | worker | model calls |
| `USER_SPEND_CAP_USD` | worker | per-user cap, default 5 |
| `JOB_SPEND_CAP_USD` | worker | most one job may spend, default 2 (a job row's `cap_usd` can lower it) |
| `CALL_CACHE_DIR` | worker | paid-answer cache on a persistent volume; the image sets `/data/llm-cache` |
| `WORKER_NAME`, `WORKER_IDLE_MS` | worker | optional: name prefix in `claimed_by`, poll interval (default 3000) |
| `MODEL_<ROLE>` | worker | optional model overrides, as for the local app |

`claim_job`, `heartbeat`, `requeue_stale_jobs` and `add_spend` are callable only with the service key. `llm_cache` has no policies, so only the service key reaches it.

## Worker

`worker/index.ts` (`npm run worker`; image `worker/Dockerfile`, built from the repo root with `docker build -f worker/Dockerfile -t mts-worker .`) runs one job at a time:

1. `claim_job(worker)` (which first requeues running jobs with no heartbeat for 2 minutes; the third stale attempt fails).
2. Checks the job's `input` (prep `{ redo? }`, exam `{ questions?, minutes? }`, read `{ n }`, grade `{ n, timing? }`) and the course/user ids.
3. Spend: budget = min(`JOB_SPEND_CAP_USD`, the row's `cap_usd`, the user's cap minus `spend.total_usd`), rounded down to cents. Under $0.05, or if `reserve_spend(user, budget, cap)` refuses, the job fails before any model call. The whole budget is reserved up front, the model client refuses paid calls past it, and afterwards `add_spend(user, actual - budget)` gives back the unspent part (also when the job fails or is lost).
4. Mirrors `courses/<user>/<course>/` into a fresh temp folder. Any object name with `..`, a leading `/`, a backslash, NUL or an empty segment fails the job before anything is downloaded.
5. Runs the same `lib/study` command the local app uses (`prep`, `exam`, `readMock`, `gradeMock`; photos from `study/mock-<n>/uploads/`), sending new lines and the running spend with `append_job_lines` every 2 s and `heartbeat` every 30 s.
6. If a heartbeat or append returns false (the job was requeued or stopped), the worker stops the command at its next model call and writes nothing more to the job or to storage.
7. Uploads files under `study/` (and the top-level `course.json` prep writes) that are new or changed, also when the command failed, so a rerun resumes from them. Inputs are never uploaded back and nothing remote is deleted. Then `finish_job` done or failed with the command's message.

The call cache is a folder on a persistent volume (`CALL_CACHE_DIR/<user id>/`), not the `llm_cache` table (kept for later): a job retried after a crash replays the answers already paid for. Deleting a user's data should also delete `CALL_CACHE_DIR/<user id>/` on the worker's volume. On Railway or Fly, attach a volume at `/data`. Chromium runs with `CHROME_NO_SANDBOX=1` inside the container.

## Security notes for server and worker code

- Jobs, attempts and spend are written only with the service key (users have select only). Create jobs server-side after the paid button, and reserve spend with `reserve_spend`.
- Deleting an account removes rows by cascade but not files: delete the user's Storage objects through the Storage API (list and remove under `<user_id>/`) first.
- Reject object names containing `..`, absolute paths or backslashes before any upload, download or temp-folder write.

## Manual smoke test on real Postgres (not automated)

On a scratch Supabase project, apply the migration, then with two test users check: user A cannot select or write user B's courses, jobs or storage objects; a user cannot insert or update `jobs`, `attempts` or `spend`; `claim_job` returns one job to two concurrent workers only once; a stale running job is requeued, and failed on the third attempt; `reserve_spend` returns false past the cap.
