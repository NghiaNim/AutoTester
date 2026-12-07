# Hosting setup

Vercel serves the site; Supabase holds Auth, Postgres and private Storage; a worker (Docker, on Railway or Fly) runs the long, paid jobs. Follow the Go-live steps in order; the sections after them are reference.

## Go-live steps

1. **Supabase project.** Create a project (note its region; put Vercel's function region close to it). Apply the migration (next section), check the `courses` bucket is private, and set Auth URLs (Sign-in section) once you know the site address; you can set a placeholder and come back.
   **Email:** Supabase's built-in email sender is for testing only (a handful of emails an hour, and it may only deliver to your project's team). Before inviting anyone, set up custom SMTP (Authentication > Emails > SMTP Settings) with a mail provider (Resend, Postmark, SES, ...), then raise the email rate limit (Authentication > Rate Limits) to what you expect, for example 30 an hour. Without this, sign-in links stop arriving after the first few.
2. **Storage CORS.** Browsers upload straight to Storage with signed URLs. Supabase's Storage API accepts cross-origin uploads from any origin by default, which is safe here because each URL is signed and single-use. If the dashboard shows an allowed-origins setting for Storage, add the site address.
3. **Worker first** (so jobs have somewhere to run): deploy it (Worker deploy, below) with `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_KEY`, the model provider's variables (`AZURE_FOUNDRY_KEY` and `AZURE_FOUNDRY_OPENAI_ENDPOINT`, or `OPENROUTER_KEY`), the spend caps and `GLOBAL_DAILY_CAP_USD`.
4. **Vercel project.** Import the repo (Framework: Next.js; Node 22; build command `next build`, the default; output default). `vercel.json` adds the security headers. Add the Vercel environment variables below (Production), including the same spend caps as the worker and `ADMIN_EMAILS` / `SIGNUPS` / `ALLOWED_EMAILS`, set `STUDY_MODE=hosted`, deploy. A deployment without `STUDY_MODE=hosted` refuses to start (the local app cannot run on Vercel). Set Functions region (Settings > Functions) near Supabase.
5. **Back to Supabase Auth:** Site URL = the Vercel address (or custom domain), Redirect URLs include `<site>/auth/callback`. Redeploy if you changed `NEXT_PUBLIC_SITE_URL` (it is read at build time).
6. **Free smoke check:** `npm run smoke -- https://<your site>` (details below).
7. **Click-through checklist** (below) once, with a real account. It spends a few dollars.

### Vercel environment variables

Server only (never `NEXT_PUBLIC_`): `SUPABASE_KEY`, `USER_SPEND_CAP_USD`, `JOB_SPEND_CAP_USD`, `MAX_CALL_USD` (the same values as the worker: the site uses them to show what is left and to refuse a paid step the worker would refuse), `ADMIN_EMAILS`, `SIGNUPS`, `ALLOWED_EMAILS`. Public (shipped to the browser): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_AUTH_GOOGLE` (optional). Plus `STUDY_MODE=hosted`. The Vercel site needs no model keys (`AZURE_FOUNDRY_*`, `OPENROUTER_KEY`, `LLM_PROVIDER`, `AZURE_PRICES`, `MODEL_<ROLE>`): only the worker calls models. The `NEXT_PUBLIC_*` values are inlined at build time, so redeploy after changing them.

Routes that check or delete stored files (`files/finish`, `uploads/finish`, account and course delete) set `export const maxDuration = 60`; Vercel's plan may cap it lower. Everything long runs on the worker, not in a function. Browser uploads go straight to Storage, so `experimental.proxyClientMaxBodySize` in `next.config.ts` matters only for the local app's multipart uploads.

### Spend knobs (owner-adjustable)

Set `USER_SPEND_CAP_USD`, `JOB_SPEND_CAP_USD` and `MAX_CALL_USD` to the same values on **both** Vercel and the worker; `GLOBAL_DAILY_CAP_USD` on the worker. Suggested launch values: `USER_SPEND_CAP_USD=15`, `JOB_SPEND_CAP_USD=3`, `MAX_CALL_USD=0.10`, `GLOBAL_DAILY_CAP_USD=25`.

- **Per account, for good.** `USER_SPEND_CAP_USD` is the most one account may ever spend. "Delete my data" does not reset it: the spend is kept in `spend_ledger` under a sha256 of the lowercased email, and a new account with that email starts from it.
- **Per job.** `JOB_SPEND_CAP_USD`, or what is left of the account's cap if less. A job needs at least 4 x `MAX_CALL_USD` + $0.05 ($0.45 with the values above): up to 4 model calls run at once, each up to `MAX_CALL_USD`. Both the site (before queueing) and the worker (before spending) apply this one rule (`lib/app/spend-rule.ts`) and refuse with a readable message.
- **Everyone, per day.** `GLOBAL_DAILY_CAP_USD` (default 25) is the most all accounts together may reserve or spend in one UTC day. `reserve_spend_for_job` checks it atomically (`daily_spend`); a job past it fails with "the app's daily spending limit ... is reached for today".
- **Who may sign up.** `SIGNUPS=invite` (the default) lets in only admins (`ADMIN_EMAILS`), addresses the owner invited on `/admin` (the `invites` table) and the bootstrap list `ALLOWED_EMAILS` (comma-separated, any case); everyone else sees "This app is invite-only for now. Ask the owner for an invite." `SIGNUPS=open` lets anyone in, each with their own per-account cap, all under the daily cap.
- **Per invite.** An invite may set its own cap, above $0 and at most $500 (the form, the table's check and the reader all hold to $500); it replaces `USER_SPEND_CAP_USD` for that address, on the site and in the worker (`invite_cap_for_user`). Empty means the default cap.

### Worker deploy

Azure Container Apps (live since 2026-12-07): resource group `autotester-rg` (westus3), registry `autotesterworker23060`, environment `autotester-env`, app `autotester-worker` (1 vCPU, 2 GiB, exactly 1 replica, no ingress). Secrets `supabase-key` and `azure-foundry-key` are referenced by `SUPABASE_KEY` and `AZURE_FOUNDRY_KEY`; the caps and `WORKER_NAME=azure` are plain env vars. There is no volume, so the paid-answer cache in `/data/llm-cache` starts empty after each restart (it costs repeat calls, never wrong answers). To ship new worker code, build from committed files only and point the app at the new tag:

```sh
git archive HEAD | tar -x -C /tmp/worker-src && cd /tmp/worker-src
az acr build -r autotesterworker23060 -t worker:$(git -C <repo> rev-parse --short HEAD) -f worker/Dockerfile --platform linux/amd64 .
az containerapp update -g autotester-rg -n autotester-worker --image autotesterworker23060.azurecr.io/worker:<tag>
az containerapp logs show -g autotester-rg -n autotester-worker --tail 20
```

Railway (recommended): New project > Deploy from GitHub repo; Settings: Dockerfile path `worker/Dockerfile`, root directory the repo root; add a Volume mounted at `/data`; Variables from the worker rows of the table below; replicas 1; no public domain or port needed. Set `RAILWAY_RUN_UID=0` so the entrypoint can own the volume. Logs: the service's Deployments > View logs; on start it logs `worker <name>: waiting for jobs (user cap ..., job cap ..., daily cap for everyone ..., max call ...)`. Healthy means that line and no cache-folder probe error.

Fly.io: `fly launch --no-deploy --dockerfile worker/Dockerfile`; remove the `[http_service]` block from `fly.toml` (the worker serves nothing); `fly volumes create data --size 1`; mount it at `/data` in `fly.toml`; `fly secrets set SUPABASE_KEY=... AZURE_FOUNDRY_KEY=... AZURE_FOUNDRY_OPENAI_ENDPOINT=... NEXT_PUBLIC_SUPABASE_URL=...` (or `OPENROUTER_KEY=...` to stay on OpenRouter) and the caps via `[env]`; `fly scale count 1`; `fly deploy`; `fly logs`.

Keep exactly one worker replica: the cache volume is not shared and spend settles per worker.

### Free smoke check

`npm run smoke -- https://<your site>` (or `SMOKE_URL=...`). No sign-in, no model calls. It checks: `/` redirects to `/login`; `/login` opens; the security headers are present; `GET /api/time` answers 200; `POST /api/courses`, `POST /api/account/delete` and `GET /api/c/<random id>/jobs/<random id>` answer 401 without a session; `/auth/callback` ignores open-redirect `next` values. Exit code 1 if any check fails.

### Click-through checklist (about $3 to $5)

- [ ] Sign in with an emailed link (and Google, if enabled); the header shows your email.
- [ ] Create a course; add a lecture file and a past exam from the browser.
- [ ] Read course (paid): prep job runs, log lines stream, finishes.
- [ ] Make mock (paid); open it and view the PDF.
- [ ] Sit it: start, timer runs, confirm.
- [ ] Upload photos of the answer pages.
- [ ] Read (paid), then Grade (paid); the report opens.
- [ ] Start a step and press Cancel while it still says "Waiting for a worker" (stop the worker first to catch it); it shows stopped and the step can start again.
- [ ] Account > Delete my data; confirm you land signed out, and in Supabase the user's rows and Storage objects are gone, `spend_ledger` has a row for the email, and within a few seconds the worker log shows nothing wrong (it removes `/data/llm-cache/<user id>/` itself from `delete_requests`).


## Apply the database migration

Migrations, in order: `supabase/migrations/0001_app.sql` (tables, row-level security, job queue functions, the private `courses` storage bucket and its policies) and `0002_invites.sql` (the `invites` table and `invite_cap_for_user`). Apply them to a fresh Supabase project, either way:

- Dashboard: open SQL Editor, paste each file in order, run.
- CLI: `supabase link --project-ref <ref>` then `supabase db push`.

Apply new migrations before deploying the site and the worker that use them. Production already has 0001. To add 0002 there: `supabase link --project-ref <ref>` then `supabase db push`, which applies only the migrations the project has not run yet (check with `supabase migration list` first). Do not edit an applied migration; add a new numbered file instead. If code ships before 0002: admins and `ALLOWED_EMAILS` can sign in and paid steps run on the default cap (a missing `invite_cap_for_user` reads as no override), but invited addresses cannot sign in (the invite lookup fails and the page says to try again) and `/admin` cannot list or save invites.

## Storage

The migration creates the bucket `courses` as private (50 MB per object, only the file types the app uses). Files live at `<user_id>/<course_id>/...`. The one policy lets a user **read** objects under their own user id, except answer keys (`key.*`): the server serves `key.pdf` with the service key once the mock is graded. Users have no insert, update or delete policy; every write goes through the server or the worker with the service key. Unfinished browser uploads live at `<user_id>/pending/<course_id>/<upload id>/` until the server checks them. Check in the dashboard that the bucket is not marked public.

## Environment variables (names only; never commit values)

| Name | Where | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel, worker | project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel | browser-safe key |
| `STUDY_MODE` | Vercel | `hosted` (unset or `local` is the local app) |
| `NEXT_PUBLIC_SITE_URL` | Vercel | the site's address, e.g. `https://study.example.com`; sign-in links return to `<it>/auth/callback` |
| `NEXT_PUBLIC_AUTH_GOOGLE` | Vercel | optional: `1` shows "Continue with Google" (set up the Google provider in Supabase first) |
| `SUPABASE_KEY` | Vercel (server only), worker | service key; never exposed to the browser |
| `LLM_PROVIDER` | worker | optional: `azure` or `openrouter`; default `azure` when `AZURE_FOUNDRY_KEY` is set, else `openrouter` |
| `AZURE_FOUNDRY_KEY` | worker | Azure AI Foundry key, sent as the `api-key` header |
| `AZURE_FOUNDRY_OPENAI_ENDPOINT` | worker | `https://<resource>.openai.azure.com/openai/v1`; calls go to `<it>/chat/completions` |
| `AZURE_FOUNDRY_PROJECT_ENDPOINT` | none yet | the Foundry project; lists deployments (`GET <it>/deployments?api-version=v1`) |
| `AZURE_PRICES` | worker | optional: JSON `{"<model>": [input, output]}` in USD per million tokens, overriding the built-in list estimates; an Azure model with no price is refused before the call |
| `OPENROUTER_KEY` | worker | model calls when the provider is `openrouter` |
| `USER_SPEND_CAP_USD` | Vercel, worker | per-account cap for good (deleting the account does not reset it), default 5 |
| `JOB_SPEND_CAP_USD` | Vercel, worker | most one job may spend, default 2 (a job row's `cap_usd` can lower it) |
| `MAX_CALL_USD` | Vercel, worker | most one model call can cost, default 0.25; a job needs 4 x this + $0.05 left |
| `GLOBAL_DAILY_CAP_USD` | worker | most all accounts together may reserve or spend per UTC day, default 25 |
| `ADMIN_EMAILS` | Vercel | comma-separated admin addresses, any case: they may always sign in and open `/admin`; no database row can make an admin |
| `SIGNUPS` | Vercel | `invite` (default): only admins, invited addresses and `ALLOWED_EMAILS` may sign in; `open`: anyone |
| `ALLOWED_EMAILS` | Vercel | bootstrap list: comma-separated addresses allowed in invite mode, any case |
| `CALL_CACHE_DIR` | worker | paid-answer cache on a persistent volume; the image sets `/data/llm-cache` |
| `WORKER_NAME`, `WORKER_IDLE_MS` | worker | optional: name prefix in `claimed_by`, poll interval (default 3000) |
| `MODEL_<ROLE>` | worker | optional model overrides, as for the local app |

### Azure AI Foundry models

With `LLM_PROVIDER=azure` (the default once `AZURE_FOUNDRY_KEY` is set) every role uses `deepseek/DeepSeek-V4.1-Flash`, a deployment in the owner's Foundry project. The spec's rule that the solver and judge come from a different family than the writer is waived on Azure by the owner (2026-12-06); set `ALLOW_SAME_FAMILY=0` and point `MODEL_SOLVE` / `MODEL_JUDGE` at another deployed family to restore it. `MODEL_<ROLE>` overrides any role.

- A model that needs a deployment answers "Deploy <model> in Azure AI Foundry (see docs/hosting.md)". Deploy it in the Foundry portal (Models + endpoints > Deploy model) under exactly that deployment name, or point `MODEL_<ROLE>` at an existing deployment.
- Deploymentless models such as `gpt-5-mini` answer "<model> is not ready yet" until the subscription has instant-inference quota for them; deploy them instead.
- Spend is computed from the reported tokens and a price table in `lib/openrouter/azure.ts` (list estimates: check the invoice). Set `AZURE_PRICES` for any other model.
- `npm run azure:smoke -- --yes` makes one tiny paid call per preset model (under $0.01 in total) and prints tokens and cost.

### What the migration creates

Tables users can read (their own rows, through RLS; never write except renaming and deleting their courses): `courses`, `jobs`, `attempts`, `spend`. Service-only tables (RLS on, no policies, no grants): `llm_cache` (kept for later), `delete_requests` (the worker drains it and removes `CALL_CACHE_DIR/<user id>/`), `upload_signs` (every upload URL the server signs: finish needs one; limits of 300 MB unfinished per course and 200 signs per user per hour), `daily_spend` (the global daily cap), `spend_ledger` (spend by email hash, outlives deleted accounts), and from 0002 `invites` (invited addresses, lowercased, with an optional note and cap override).

Functions, all `security definer` with an empty `search_path` and callable only with the service key: `claim_job`, `heartbeat`, `requeue_stale_jobs`, `finish_job`, `append_job_lines`, `add_spend`, `reserve_spend_for_job` (per-account and daily cap; answers `ok`, `user_cap`, `daily_cap` or `refused`), `settle_job_spend`, `record_spend_ledger`, and from 0002 `invite_cap_for_user` (an invite's cap override by user id). Trigger: `seed_spend_from_ledger` on `auth.users` insert starts a returning email's `spend` from its ledger total.

## Sign-in (Supabase Auth)

Hosted mode serves Next directly (`next build` / `next start`, or Vercel). `server.ts` (`npm run app`) is the local app only: it adds the LAN gate and access token, which hosted mode replaces with sign-in.

- `/login` emails a magic link (`signInWithOtp`); with `NEXT_PUBLIC_AUTH_GOOGLE=1` it also offers Google (`signInWithOAuth`). Both return to `/auth/callback`, which exchanges the code (or an email template's `token_hash` + `type`) for a session cookie and goes to `next`. `next` must be a path on this site; anything else (`//host`, `https://host`, backslashes) goes to `/`.
- Invite mode (`SIGNUPS` unset or `invite`): only admins (`ADMIN_EMAILS`), invited addresses and `ALLOWED_EMAILS` get in. `/auth/login` checks before asking Supabase for anything, so an uninvited address gets no link and no account. `/auth/callback` checks again (this covers Google): an uninvited user is signed straight back out, and an account Google just made for them is deleted when it was created in the last 10 minutes and holds no courses or jobs. If `getUser` fails there, the page says to try again instead of "invite-only". Both show "This app is invite-only for now. Ask the owner for an invite."
- Email checks: admin, invite and cap decisions all key off the user's email, and only a confirmed one counts (`email_confirmed_at` from `getUser()`); an unconfirmed address is treated as not allowed. Keep Authentication > Sign In / Providers > Email > **Confirm email** and **Secure email change** turned on in Supabase, or someone could claim an invited or admin address without owning it.
- Accounts made without the app: anyone holding the public anon key can call Supabase's sign-up API directly. That creates an auth user, but it is inert: the callback and `proxy.ts` refuse it (not invited or not confirmed), so it can reach no page, API or paid step. Delete strays from the dashboard if they pile up.
- Revoking: every signed-in request (pages and API) checks again in `proxy.ts`, with no cache across requests. Removing someone's invite signs them out on their next request (a page goes to the invite-only message, an API call gets 403). If the invite list cannot be read, that request gets 503 and the session is kept.
- Inviting (the owner's flow): sign in with an `ADMIN_EMAILS` address, click Admin in the header, add the person's email (optional note and cap override), then copy the invite message ("You're invited to Mock Test Studio: open https://<site>/login and sign in with <email>.") and send it yourself. `/admin` also lists who has signed up, their last sign-in and spend. Addresses that `ADMIN_EMAILS` or `ALLOWED_EMAILS` let in are marked: removing their invite does not sign them out (take them off the env list for that). `/admin` and `/api/admin/*` are a 404 for everyone else; the add and remove routes are POST only with the same cross-site checks as the other forms.
- Sign out is a POST to `/auth/sign-out`. The header shows the signed-in email and Sign out.
- `proxy.ts` (Next 16's proxy, formerly middleware) refreshes the session on every request and writes refreshed cookies to the browser and to the request the page sees. A page without a session redirects to `/login?next=<path>`; API routes answer 401 themselves. In local mode the proxy does nothing.
- Supabase dashboard, Authentication > URL Configuration: set Site URL to `NEXT_PUBLIC_SITE_URL` and add `<NEXT_PUBLIC_SITE_URL>/auth/callback` to Redirect URLs (plus `http://localhost:3000/auth/callback` for a local hosted-mode test). For Google, add the Google provider's client id and secret under Authentication > Providers.
- Magic links use the PKCE flow, so the link must be opened in the browser that asked for it. To allow another browser, change the Magic Link email template to link to `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=magiclink`.

## Worker

`worker/index.ts` (`npm run worker`; image `worker/Dockerfile`, built from the repo root with `docker build -f worker/Dockerfile -t mts-worker .`) runs one job at a time:

1. `claim_job(worker)` (which first requeues running jobs with no heartbeat for 2 minutes; the third stale attempt fails).
2. Checks the job's `input` (prep `{ redo? }`, exam `{ questions?, minutes? }`, read `{ n }`, grade `{ n, timing? }`) and the course/user ids.
3. Spend: budget = min(`JOB_SPEND_CAP_USD`, the row's `cap_usd`, the user's cap minus `spend.total_usd`), rounded down to cents. The model client gets budget minus a margin of 4 calls in flight × `MAX_CALL_USD` (the client never lets more than 4 calls run at once). If budget is under margin + $0.05 (with the defaults, $1.05), or `reserve_spend_for_job(job, worker, budget, cap, daily_cap)` refuses (past the account's cap, or past `GLOBAL_DAILY_CAP_USD` for today), the job fails with a readable message before any model call. The reservation is recorded on the job (`jobs.reserved_usd`, and the UTC day in `jobs.reserved_on`, so refunds and settlements adjust that day's `daily_spend` too). On done, failed, lost and shutdown the worker calls `settle_job_spend(job, worker, actual)`, which swaps the reservation for the actual spend once (retried once on the done path; on failure it settles before finishing). `finish_job` also gives back any reservation still on the row (reserved minus reported spend, never negative) and zeroes it in the same statement, so a lost settle or reserve response cannot strand a reservation on a finished job. A worker that dies before settling is covered by `requeue_stale_jobs`, which refunds `reserved_usd - spent_usd` (never negative) and zeroes the reservation.
   Residual bound: a user's recorded spend stays within the cap as long as no single call costs more than `MAX_CALL_USD`. After a crash, calls paid after the last line flush (up to 2 s) are refunded as if unspent, so the ledger can undercount by those calls.
4. Mirrors only what the job reads from `courses/<user>/<course>/` into a fresh temp folder: prep, the course's own files and the json at the top of `study/`; exam, `course.json`, the files at the top of `study/` and every mock's `exam.json` and `rounds.json`; read and grade, the json at the top of `study/` and that mock's folder. Any object name with `..`, a leading `/`, a backslash, NUL or an empty segment fails the job before anything is downloaded.
5. Runs the same `lib/study` command the local app uses (`prep`, `exam`, `readMock`, `gradeMock`; photos from `study/mock-<n>/uploads/`), sending new lines and the running spend with `append_job_lines` every 2 s and `heartbeat` every 30 s.
6. Lease: heartbeats run from before the download until the last upload. If a heartbeat, append or finish returns false (the job was requeued or stopped), the worker stops the command at its next model call and writes nothing more to the job or to storage. Before uploading it needs one heartbeat that answers true (a throwing heartbeat is retried up to 3 times and never counts as a yes), and it checks the lease again before each file.
7. Uploads files under `study/` (and the top-level `course.json` prep writes) that are new or changed, also when the command failed, so a rerun resumes from them. Inputs are never uploaded back. The only remote delete: after a prep that finished, `study/.redo-pending` (the app sets it when the course's files change; prep redoes every output while it is there). Then `finish_job` done or failed with the command's message.
8. Shutdown (SIGTERM on redeploy): the job in hand stops at once, its spend is settled (5 s timeout) and it is left running, so `claim_job` requeues it after 2 minutes and the retry replays the cached answers. The process exits within 15 s.

The call cache is a folder on a persistent volume (`CALL_CACHE_DIR/<user id>/`), not the `llm_cache` table (kept for later): a job retried after a crash replays the answers already paid for. "Delete my data" adds a `delete_requests` row, and the worker removes `CALL_CACHE_DIR/<user id>/` before its next job. On Railway or Fly, attach a volume at `/data`. Chromium runs with `CHROME_NO_SANDBOX=1` inside the container. The image is pinned to `node:22-bookworm-slim`, whose `util-linux` provides `setpriv`.

Volume ownership: a fresh volume is usually owned by root. The image's entrypoint (`worker/entrypoint.sh`) starts as root, creates `CALL_CACHE_DIR`, gives it to the `node` user, then drops to `node` with `setpriv`, with `HOME=/home/node` so npm and Chromium write their caches in node's home. If the host forces a non-root user instead, give that UID ownership of the volume (on Fly, run `chown` from a one-off machine; on Railway, set `RAILWAY_RUN_UID=0` so the entrypoint can fix it). At start-up the worker writes and deletes a probe file in `CALL_CACHE_DIR` and exits with a clear message if it cannot, so no answer is ever paid for and then lost.

## Security notes for server and worker code

- Jobs, attempts and spend are written only with the service key (users have select only). Create jobs server-side after the paid button. The worker reserves each job's spend with `reserve_spend_for_job` and settles it with `settle_job_spend`, so server code does not reserve spend itself.
- Courses are created by the server with the service key after counting the user's courses (at most 50); users have no insert policy. Queued jobs are cancelled by the server too (`POST /api/c/<course>/jobs/<id>/cancel`, queued -> stopped in one conditional update).
- "Delete my data" (`lib/app/account.ts`) cancels the user's queued jobs and refuses while one is running, removes their Storage objects through the Storage API (rows cascade, files do not), records their spend in `spend_ledger`, deletes their rows, files a `delete_requests` row for the worker's cache, deletes the auth user and clears this browser's session (`signOut({ scope: "local" })`).
- Reject object names containing `..`, absolute paths or backslashes before any upload, download or temp-folder write.

## Manual smoke test on real Postgres (not automated)

On a scratch Supabase project, apply the migration, then with two test users check: user A cannot select or write user B's courses, jobs or storage objects; a user cannot insert or update `jobs`, `attempts` or `spend`; `claim_job` returns one job to two concurrent workers only once; a stale running job is requeued, and failed on the third attempt; `reserve_spend_for_job` answers `user_cap` past the account's cap and `daily_cap` past `daily_cap` (and then leaves `spend` and `daily_spend` unchanged); a user cannot read `key.pdf` from Storage or insert a `courses` row; deleting a user leaves a `spend_ledger` row, and signing up again with that email starts `spend` from it; a stale job with `reserved_usd` 1 and `spent_usd` 0.3 gives 0.7 back to `spend` when requeued; `settle_job_spend` works only once per reservation.
