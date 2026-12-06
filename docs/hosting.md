# Hosting setup

Vercel serves the site; Supabase holds Auth, Postgres and private Storage; a worker (Docker, on Railway or Fly) runs the long, paid jobs. Follow the Go-live steps in order; the sections after them are reference.

## Go-live steps

1. **Supabase project.** Create a project (note its region; put Vercel's function region close to it). Apply the migration (next section), check the `courses` bucket is private, and set Auth URLs (Sign-in section) once you know the site address; you can set a placeholder and come back.
2. **Storage CORS.** Browsers upload straight to Storage with signed URLs. Supabase's Storage API accepts cross-origin uploads from any origin by default, which is safe here because each URL is signed and single-use. If the dashboard shows an allowed-origins setting for Storage, add the site address.
3. **Worker first** (so jobs have somewhere to run): deploy it (Worker deploy, below) with `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_KEY`, `OPENROUTER_KEY` and the spend caps.
4. **Vercel project.** Import the repo (Framework: Next.js; Node 22; build command `next build`, the default; output default). `vercel.json` adds the security headers. Add the Vercel environment variables below (Production), set `STUDY_MODE=hosted`, deploy. Set Functions region (Settings > Functions) near Supabase.
5. **Back to Supabase Auth:** Site URL = the Vercel address (or custom domain), Redirect URLs include `<site>/auth/callback`. Redeploy if you changed `NEXT_PUBLIC_SITE_URL` (it is read at build time).
6. **Free smoke check:** `npm run smoke -- https://<your site>` (details below).
7. **Click-through checklist** (below) once, with a real account. It spends a few dollars.

### Vercel environment variables

Server only (never `NEXT_PUBLIC_`): `SUPABASE_KEY`. Public (shipped to the browser): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_AUTH_GOOGLE` (optional). Plus `STUDY_MODE=hosted`. The Vercel site needs no `OPENROUTER_KEY`: only the worker calls models. The `NEXT_PUBLIC_*` values are inlined at build time, so redeploy after changing them.

Routes that check or delete stored files (`files/finish`, `uploads/finish`, account and course delete) set `export const maxDuration = 60`; Vercel's plan may cap it lower. Everything long runs on the worker, not in a function.

### Spend knobs (set on the worker; owner-adjustable)

Suggested launch values: `USER_SPEND_CAP_USD=15` per user, `JOB_SPEND_CAP_USD=3` per job, `MAX_CALL_USD=0.10` per model call. A prep or mock job needs the job cap above the in-flight margin plus $0.05 (4 x `MAX_CALL_USD` + $0.05 = $0.45 here). Raise or lower freely; the worker refuses a job with a readable message when the budget is short.

### Worker deploy

Railway (recommended): New project > Deploy from GitHub repo; Settings: Dockerfile path `worker/Dockerfile`, root directory the repo root; add a Volume mounted at `/data`; Variables from the worker rows of the table below; replicas 1; no public domain or port needed. Set `RAILWAY_RUN_UID=0` so the entrypoint can own the volume. Logs: the service's Deployments > View logs; on start it logs `worker <name>: waiting for jobs (user cap ..., job cap ...)`. Healthy means that line and no cache-folder probe error.

Fly.io: `fly launch --no-deploy --dockerfile worker/Dockerfile`; remove the `[http_service]` block from `fly.toml` (the worker serves nothing); `fly volumes create data --size 1`; mount it at `/data` in `fly.toml`; `fly secrets set SUPABASE_KEY=... OPENROUTER_KEY=... NEXT_PUBLIC_SUPABASE_URL=...` and the caps via `[env]`; `fly scale count 1`; `fly deploy`; `fly logs`.

Keep exactly one worker replica: the cache volume is not shared and spend settles per worker.

### Free smoke check

`npm run smoke -- https://<your site>` (or `SMOKE_URL=...`). No sign-in, no model calls. It checks: `/` redirects to `/login`; `/login` opens; the security headers are present; `/api/courses`, `/api/time` and `/api/account/delete` answer 401 without a session; `/auth/callback` ignores open-redirect `next` values. Exit code 1 if any check fails.

### Click-through checklist (about $3 to $5)

- [ ] Sign in with an emailed link (and Google, if enabled); the header shows your email.
- [ ] Create a course; add a lecture file and a past exam from the browser.
- [ ] Read course (paid): prep job runs, log lines stream, finishes.
- [ ] Make mock (paid); open it and view the PDF.
- [ ] Sit it: start, timer runs, confirm.
- [ ] Upload photos of the answer pages.
- [ ] Read (paid), then Grade (paid); the report opens.
- [ ] Account > Delete my data; confirm you land signed out, and in Supabase the user's rows and Storage objects are gone. Also delete `/data/llm-cache/<user id>/` on the worker volume.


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
| `STUDY_MODE` | Vercel | `hosted` (unset or `local` is the local app) |
| `NEXT_PUBLIC_SITE_URL` | Vercel | the site's address, e.g. `https://study.example.com`; sign-in links return to `<it>/auth/callback` |
| `NEXT_PUBLIC_AUTH_GOOGLE` | Vercel | optional: `1` shows "Continue with Google" (set up the Google provider in Supabase first) |
| `SUPABASE_KEY` | Vercel (server only), worker | service key; never exposed to the browser |
| `OPENROUTER_KEY` | worker | model calls |
| `USER_SPEND_CAP_USD` | worker | per-user cap, default 5 |
| `JOB_SPEND_CAP_USD` | worker | most one job may spend, default 2 (a job row's `cap_usd` can lower it) |
| `CALL_CACHE_DIR` | worker | paid-answer cache on a persistent volume; the image sets `/data/llm-cache` |
| `MAX_CALL_USD` | worker | most one model call can cost, default 0.25; sets the in-flight margin (below) |
| `WORKER_NAME`, `WORKER_IDLE_MS` | worker | optional: name prefix in `claimed_by`, poll interval (default 3000) |
| `MODEL_<ROLE>` | worker | optional model overrides, as for the local app |

`claim_job`, `heartbeat`, `requeue_stale_jobs` and `add_spend` are callable only with the service key. `llm_cache` has no policies, so only the service key reaches it.

## Sign-in (Supabase Auth)

Hosted mode serves Next directly (`next build` / `next start`, or Vercel). `server.ts` (`npm run app`) is the local app only: it adds the LAN gate and access token, which hosted mode replaces with sign-in.

- `/login` emails a magic link (`signInWithOtp`); with `NEXT_PUBLIC_AUTH_GOOGLE=1` it also offers Google (`signInWithOAuth`). Both return to `/auth/callback`, which exchanges the code (or an email template's `token_hash` + `type`) for a session cookie and goes to `next`. `next` must be a path on this site; anything else (`//host`, `https://host`, backslashes) goes to `/`.
- Sign out is a POST to `/auth/sign-out`. The header shows the signed-in email and Sign out.
- `proxy.ts` (Next 16's proxy, formerly middleware) refreshes the session on every request and writes refreshed cookies to the browser and to the request the page sees. A page without a session redirects to `/login?next=<path>`; API routes answer 401 themselves. In local mode the proxy does nothing.
- Supabase dashboard, Authentication > URL Configuration: set Site URL to `NEXT_PUBLIC_SITE_URL` and add `<NEXT_PUBLIC_SITE_URL>/auth/callback` to Redirect URLs (plus `http://localhost:3000/auth/callback` for a local hosted-mode test). For Google, add the Google provider's client id and secret under Authentication > Providers.
- Magic links use the PKCE flow, so the link must be opened in the browser that asked for it. To allow another browser, change the Magic Link email template to link to `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=magiclink`.

## Worker

`worker/index.ts` (`npm run worker`; image `worker/Dockerfile`, built from the repo root with `docker build -f worker/Dockerfile -t mts-worker .`) runs one job at a time:

1. `claim_job(worker)` (which first requeues running jobs with no heartbeat for 2 minutes; the third stale attempt fails).
2. Checks the job's `input` (prep `{ redo? }`, exam `{ questions?, minutes? }`, read `{ n }`, grade `{ n, timing? }`) and the course/user ids.
3. Spend: budget = min(`JOB_SPEND_CAP_USD`, the row's `cap_usd`, the user's cap minus `spend.total_usd`), rounded down to cents. The model client gets budget minus a margin of 4 calls in flight × `MAX_CALL_USD` (the client never lets more than 4 calls run at once). If budget is under margin + $0.05 (with the defaults, $1.05), or `reserve_spend_for_job(job, worker, budget, cap)` refuses, the job fails with a readable "Spend cap reached" message before any model call. The reservation is recorded on the job (`jobs.reserved_usd`). On done, failed, lost and shutdown the worker calls `settle_job_spend(job, worker, actual)`, which swaps the reservation for the actual spend once (retried once on the done path; on failure it settles before finishing). `finish_job` also gives back any reservation still on the row (reserved minus reported spend, never negative) and zeroes it in the same statement, so a lost settle or reserve response cannot strand a reservation on a finished job. A worker that dies before settling is covered by `requeue_stale_jobs`, which refunds `reserved_usd - spent_usd` (never negative) and zeroes the reservation.
   Residual bound: a user's recorded spend stays within the cap as long as no single call costs more than `MAX_CALL_USD`. After a crash, calls paid after the last line flush (up to 2 s) are refunded as if unspent, so the ledger can undercount by those calls.
4. Mirrors `courses/<user>/<course>/` into a fresh temp folder. Any object name with `..`, a leading `/`, a backslash, NUL or an empty segment fails the job before anything is downloaded.
5. Runs the same `lib/study` command the local app uses (`prep`, `exam`, `readMock`, `gradeMock`; photos from `study/mock-<n>/uploads/`), sending new lines and the running spend with `append_job_lines` every 2 s and `heartbeat` every 30 s.
6. Lease: heartbeats run from before the download until the last upload. If a heartbeat, append or finish returns false (the job was requeued or stopped), the worker stops the command at its next model call and writes nothing more to the job or to storage. Before uploading it needs one heartbeat that answers true (a throwing heartbeat is retried up to 3 times and never counts as a yes), and it checks the lease again before each file.
7. Uploads files under `study/` (and the top-level `course.json` prep writes) that are new or changed, also when the command failed, so a rerun resumes from them. Inputs are never uploaded back and nothing remote is deleted. Then `finish_job` done or failed with the command's message.
8. Shutdown (SIGTERM on redeploy): the job in hand stops at once, its spend is settled (5 s timeout) and it is left running, so `claim_job` requeues it after 2 minutes and the retry replays the cached answers. The process exits within 15 s.

The call cache is a folder on a persistent volume (`CALL_CACHE_DIR/<user id>/`), not the `llm_cache` table (kept for later): a job retried after a crash replays the answers already paid for. Deleting a user's data should also delete `CALL_CACHE_DIR/<user id>/` on the worker's volume. On Railway or Fly, attach a volume at `/data`. Chromium runs with `CHROME_NO_SANDBOX=1` inside the container.

Volume ownership: a fresh volume is usually owned by root. The image's entrypoint (`worker/entrypoint.sh`) starts as root, creates `CALL_CACHE_DIR`, gives it to the `node` user, then drops to `node` with `setpriv`, with `HOME=/home/node` so npm and Chromium write their caches in node's home. If the host forces a non-root user instead, give that UID ownership of the volume (on Fly, run `chown` from a one-off machine; on Railway, set `RAILWAY_RUN_UID=0` so the entrypoint can fix it). At start-up the worker writes and deletes a probe file in `CALL_CACHE_DIR` and exits with a clear message if it cannot, so no answer is ever paid for and then lost.

## Security notes for server and worker code

- Jobs, attempts and spend are written only with the service key (users have select only). Create jobs server-side after the paid button. The worker reserves each job's spend with `reserve_spend_for_job` and settles it with `settle_job_spend`, so server code does not reserve spend itself.
- Deleting an account removes rows by cascade but not files: delete the user's Storage objects through the Storage API (list and remove under `<user_id>/`) first.
- Reject object names containing `..`, absolute paths or backslashes before any upload, download or temp-folder write.

## Manual smoke test on real Postgres (not automated)

On a scratch Supabase project, apply the migration, then with two test users check: user A cannot select or write user B's courses, jobs or storage objects; a user cannot insert or update `jobs`, `attempts` or `spend`; `claim_job` returns one job to two concurrent workers only once; a stale running job is requeued, and failed on the third attempt; `reserve_spend` and `reserve_spend_for_job` return false past the cap; a stale job with `reserved_usd` 1 and `spent_usd` 0.3 gives 0.7 back to `spend` when requeued; `settle_job_spend` works only once per reservation.
