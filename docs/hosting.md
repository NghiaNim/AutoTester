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

`claim_job`, `heartbeat`, `requeue_stale_jobs` and `add_spend` are callable only with the service key. `llm_cache` has no policies, so only the service key reaches it.
