-- Hosted app schema: tables, row-level security, job queue functions, storage.

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  -- Lets jobs and attempts reference (course, owner) together, so a row can never name another user's course.
  unique (id, user_id)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  course_id uuid not null,
  kind text not null check (kind in ('prep', 'exam', 'read', 'grade')),
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'stopped')),
  attempts integer not null default 0,
  lines jsonb not null default '[]'::jsonb,
  error text,
  spent_usd numeric not null default 0,
  -- What the worker reserved against the user's spend cap for this attempt; settled (or refunded on requeue) to 0.
  reserved_usd numeric not null default 0,
  -- The UTC day the reservation was counted against the global daily cap (daily_spend), so refunds and settlements
  -- adjust that day even after midnight.
  reserved_on date,
  cap_usd numeric,
  input jsonb not null default '{}'::jsonb,
  claimed_by text,
  heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (course_id, user_id) references public.courses (id, user_id) on delete cascade
);

create table public.attempts (
  course_id uuid not null,
  mock_n integer not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  exam_id text not null,
  minutes numeric not null check (minutes > 0),
  extra_time_factor numeric not null default 1 check (extra_time_factor in (1, 1.25, 1.5, 2)),
  started_at timestamptz not null default now(),
  deadline timestamptz not null,
  time_up_at timestamptz,
  primary key (course_id, mock_n),
  foreign key (course_id, user_id) references public.courses (id, user_id) on delete cascade
);

create table public.spend (
  user_id uuid primary key references auth.users (id) on delete cascade,
  total_usd numeric not null default 0
);

-- Service-only paid-answer cache: RLS on, no policies.
create table public.llm_cache (
  key text primary key,
  response jsonb not null,
  created_at timestamptz not null default now()
);

-- Service-only: "delete my data" asks the worker to remove its call cache folder CALL_CACHE_DIR/<user_id>/; the worker
-- drains these each loop. RLS on, no policies. No foreign key to auth.users: the request must outlive the deleted user.
create table public.delete_requests (
  user_id uuid not null,
  requested_at timestamptz not null default now()
);

-- Service-only: every upload URL the server signs, so unfinished uploads can be counted (pending bytes per course,
-- signs per user per hour) and finish can require a sign it made. RLS on, no policies. No foreign key to courses: the
-- hourly count must survive deleting a course.
create table public.upload_signs (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  course_id uuid not null,
  size bigint not null check (size >= 0),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

-- Service-only: what all users together reserved or spent on each UTC day, against GLOBAL_DAILY_CAP_USD
-- (reserve_spend_for_job). RLS on, no policies.
create table public.daily_spend (
  day date primary key,
  total_usd numeric not null default 0
);

-- Service-only: the most each email address has spent, keyed by sha256 of the lowercased email. Written by
-- record_spend_ledger when a user deletes their data, and read back into spend when that email signs up again
-- (seed_spend_from_ledger), so deleting an account never resets the per-user cap. No foreign key: it outlives the user.
create table public.spend_ledger (
  email_hash text primary key,
  total_usd numeric not null default 0
);

create index jobs_status_created_idx on public.jobs (status, created_at);
create index jobs_user_course_idx on public.jobs (user_id, course_id);
-- One queued or running job per course: two simultaneous starts cannot both queue.
create unique index jobs_one_active_per_course on public.jobs (course_id) where status in ('queued', 'running');
create index courses_user_idx on public.courses (user_id);
create index delete_requests_requested_idx on public.delete_requests (requested_at);
create index upload_signs_user_created_idx on public.upload_signs (user_id, created_at);
create index upload_signs_course_created_idx on public.upload_signs (course_id, created_at);

alter table public.courses enable row level security;
alter table public.jobs enable row level security;
alter table public.attempts enable row level security;
alter table public.spend enable row level security;
alter table public.llm_cache enable row level security;
alter table public.delete_requests enable row level security;
alter table public.upload_signs enable row level security;
alter table public.daily_spend enable row level security;
alter table public.spend_ledger enable row level security;

-- Owner policies. Users may rename and delete their courses; the server creates them (with the service key, after
-- counting the user's courses against the limit). Jobs, attempts and spend are select-only for users and written by the
-- server with the service key.
create policy courses_owner_select on public.courses for select to authenticated
  using (user_id = (select auth.uid()));
create policy courses_owner_update on public.courses for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy courses_owner_delete on public.courses for delete to authenticated
  using (user_id = (select auth.uid()));

create policy jobs_owner_select on public.jobs for select to authenticated
  using (user_id = (select auth.uid()));

create policy attempts_owner_select on public.attempts for select to authenticated
  using (user_id = (select auth.uid()));

-- Spend is readable by its owner; only the service role writes it (add_spend).
create policy spend_owner_select on public.spend for select to authenticated
  using (user_id = (select auth.uid()));

-- Job queue functions (service role only).
create or replace function public.requeue_stale_jobs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer := 0;
  stale record;
begin
  for stale in
    select j.id, j.user_id, j.reserved_on, greatest(j.reserved_usd - j.spent_usd, 0) as refund
      from public.jobs j
     where j.status = 'running'
       and (j.heartbeat_at is null or j.heartbeat_at < now() - interval '2 minutes')
       for update skip locked
  loop
    -- Give back the part of a dead worker's reservation it had not reported as spent, to the user and to that day.
    if stale.refund > 0 then
      update public.spend set total_usd = greatest(total_usd - stale.refund, 0) where user_id = stale.user_id;
      update public.daily_spend set total_usd = greatest(total_usd - stale.refund, 0) where day = stale.reserved_on;
    end if;
    update public.jobs
       set status = case when attempts < 3 then 'queued' else 'failed' end,
           error = case when attempts < 3 then error else 'Worker stopped responding; gave up after 3 attempts' end,
           finished_at = case when attempts < 3 then null else now() end,
           claimed_by = null,
           reserved_usd = 0
     where id = stale.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;

create or replace function public.claim_job(worker text)
returns setof public.jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.requeue_stale_jobs();
  return query
  update public.jobs j
     set status = 'running',
         attempts = j.attempts + 1,
         claimed_by = worker,
         heartbeat_at = now()
   where j.id = (
     select id from public.jobs
      where status = 'queued'
      order by created_at
      for update skip locked
      limit 1
   )
  returning j.*;
end;
$$;

create or replace function public.heartbeat(job uuid, worker text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  update public.jobs set heartbeat_at = now()
   where id = job and claimed_by = worker and status = 'running';
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

create or replace function public.finish_job(job uuid, worker text, status text, error text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  -- One statement: finish the row, zero its reservation and give back whatever was reserved but not reported spent
  -- (normally 0, because the worker settles first; this covers a lost settle or reserve response).
  with target as (
    select j.id, j.user_id, j.reserved_on, greatest(j.reserved_usd - j.spent_usd, 0) as refund
      from public.jobs j
     where j.id = job and j.claimed_by = worker and j.status = 'running'
       and finish_job.status in ('done', 'failed', 'stopped')
       for update
  ), finished as (
    update public.jobs j
       set status = finish_job.status, error = finish_job.error, finished_at = now(), reserved_usd = 0
      from target t
     where j.id = t.id
    returning t.user_id, t.reserved_on, t.refund
  ), refunded as (
    update public.spend s
       set total_usd = greatest(s.total_usd - f.refund, 0)
      from finished f
     where s.user_id = f.user_id and f.refund > 0
    returning 1
  ), refunded_day as (
    update public.daily_spend d
       set total_usd = greatest(d.total_usd - f.refund, 0)
      from finished f
     where d.day = f.reserved_on and f.refund > 0
    returning 1
  )
  select count(*) into n from finished;
  return n > 0;
end;
$$;

create or replace function public.append_job_lines(job uuid, worker text, lines jsonb, spent numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  update public.jobs j
     set lines = j.lines || append_job_lines.lines,
         spent_usd = append_job_lines.spent,
         heartbeat_at = now()
   where j.id = job and j.claimed_by = worker and j.status = 'running';
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

create or replace function public.add_spend(user_id uuid, usd numeric)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.spend as s (user_id, total_usd) values (add_spend.user_id, add_spend.usd)
  on conflict (user_id) do update set total_usd = s.total_usd + excluded.total_usd;
$$;

-- Reserves `usd` of the job owner's cap for a job this worker holds, and records it on the job. Also counts it
-- against the global daily cap (daily_spend, UTC day), so all users together cannot pass GLOBAL_DAILY_CAP_USD a day.
-- Returns 'ok', 'user_cap' (past the owner's cap), 'daily_cap' (past today's global cap) or 'refused' (not held).
create or replace function public.reserve_spend_for_job(job uuid, worker text, usd numeric, cap numeric, daily_cap numeric)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  n integer;
  today date := (now() at time zone 'utc')::date;
begin
  select j.user_id into owner from public.jobs j
   where j.id = job and j.claimed_by = worker and j.status = 'running'
   for update;
  if owner is null or usd < 0 then
    return 'refused';
  end if;
  -- The day's row is locked until this transaction ends, so concurrent reservations queue behind it.
  insert into public.daily_spend as d (day, total_usd)
  select today, usd where usd <= daily_cap
  on conflict (day) do update set total_usd = d.total_usd + excluded.total_usd
    where d.total_usd + excluded.total_usd <= daily_cap;
  get diagnostics n = row_count;
  if n = 0 then
    return 'daily_cap';
  end if;
  insert into public.spend as s (user_id, total_usd)
  select owner, usd where usd <= cap
  on conflict (user_id) do update set total_usd = s.total_usd + excluded.total_usd
    where s.total_usd + excluded.total_usd <= cap;
  get diagnostics n = row_count;
  if n = 0 then
    update public.daily_spend set total_usd = greatest(total_usd - usd, 0) where day = today;
    return 'user_cap';
  end if;
  update public.jobs j set reserved_usd = j.reserved_usd + usd, reserved_on = today where j.id = job;
  return 'ok';
end;
$$;

-- Replaces the job's reservation with what it actually spent (once: the reservation is then 0). Any status, so a
-- job stopped by its owner still settles; false when this worker does not hold it or nothing is reserved.
create or replace function public.settle_job_spend(job uuid, worker text, actual numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  reserved numeric;
  reserved_day date;
begin
  select j.user_id, j.reserved_usd, j.reserved_on into owner, reserved, reserved_day from public.jobs j
   where j.id = job and j.claimed_by = worker and j.reserved_usd > 0
   for update;
  if owner is null then
    return false;
  end if;
  update public.spend set total_usd = greatest(total_usd + (actual - reserved), 0) where user_id = owner;
  update public.daily_spend set total_usd = greatest(total_usd + (actual - reserved), 0) where day = reserved_day;
  update public.jobs j set reserved_usd = 0, spent_usd = actual where j.id = job;
  return true;
end;
$$;

-- Before a user's rows go ("delete my data"): keeps the most their email has spent, so signing up again with the same
-- email starts from that spend instead of a fresh cap.
create or replace function public.record_spend_ledger(u uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.spend_ledger as l (email_hash, total_usd)
  select encode(sha256(convert_to(lower(au.email), 'UTF8')), 'hex'), coalesce(s.total_usd, 0)
    from auth.users au
    left join public.spend s on s.user_id = au.id
   where au.id = u and au.email is not null
  on conflict (email_hash) do update set total_usd = greatest(l.total_usd, excluded.total_usd);
$$;

-- A new auth user whose email has spent before starts with that spend.
create or replace function public.seed_spend_from_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.spend as s (user_id, total_usd)
  select new.id, l.total_usd
    from public.spend_ledger l
   where new.email is not null
     and l.email_hash = encode(sha256(convert_to(lower(new.email), 'UTF8')), 'hex')
     and l.total_usd > 0
  on conflict (user_id) do update set total_usd = greatest(s.total_usd, excluded.total_usd);
  return new;
end;
$$;

create trigger seed_spend_from_ledger after insert on auth.users for each row execute function public.seed_spend_from_ledger();

revoke all on function public.requeue_stale_jobs() from public, anon, authenticated;
grant execute on function public.requeue_stale_jobs() to service_role;
revoke all on function public.claim_job(text) from public, anon, authenticated;
grant execute on function public.claim_job(text) to service_role;
revoke all on function public.heartbeat(uuid, text) from public, anon, authenticated;
grant execute on function public.heartbeat(uuid, text) to service_role;
revoke all on function public.finish_job(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_job(uuid, text, text, text) to service_role;
revoke all on function public.append_job_lines(uuid, text, jsonb, numeric) from public, anon, authenticated;
grant execute on function public.append_job_lines(uuid, text, jsonb, numeric) to service_role;
revoke all on function public.add_spend(uuid, numeric) from public, anon, authenticated;
grant execute on function public.add_spend(uuid, numeric) to service_role;
revoke all on function public.reserve_spend_for_job(uuid, text, numeric, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_spend_for_job(uuid, text, numeric, numeric, numeric) to service_role;
revoke all on function public.record_spend_ledger(uuid) from public, anon, authenticated;
grant execute on function public.record_spend_ledger(uuid) to service_role;
revoke all on function public.seed_spend_from_ledger() from public, anon, authenticated;
revoke all on function public.settle_job_spend(uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.settle_job_spend(uuid, text, numeric) to service_role;

-- Table privileges: users cannot create courses or write jobs, attempts or spend, and never touch the service-only tables.
revoke insert on public.courses from authenticated, anon;
revoke insert, update, delete on public.jobs from authenticated, anon;
revoke insert, update, delete on public.attempts from authenticated, anon;
revoke insert, update, delete on public.spend from authenticated, anon;
revoke all on public.llm_cache from anon, authenticated;
revoke all on public.delete_requests from anon, authenticated;
revoke all on public.upload_signs from anon, authenticated;
revoke all on public.daily_spend from anon, authenticated;
revoke all on public.spend_ledger from anon, authenticated;

-- Private storage bucket; objects live under <user_id>/<course_id>/...
-- Defence in depth for uploads that go straight from the browser to Storage (the app checks every object again before
-- using it): at most 50 MB per object (lib/app/course-files.ts FILE_LIMIT_BYTES), and only the types the app and the
-- worker write. octet-stream stays allowed because the worker uploads outputs with a type it cannot name that way.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('courses', 'courses', false, 52428800, array[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png', 'image/jpeg', 'image/heic', 'image/heif',
  'application/json', 'text/*', 'application/octet-stream'
])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy courses_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text
         and storage.filename(name) not like 'key.%');
-- Users may only read their own objects, and never an answer key (key.pdf, key.json): the server serves key.pdf with
-- the service key once the mock is graded. There is deliberately no insert, update or delete policy: every write (the
-- browser's uploads through URLs the server signs for a pending path it picks, moving a checked upload into place, the
-- app's own files, removals, the worker's outputs) goes through the service key on the server, after the session and
-- course ownership are checked. So nobody can plant or change files the worker trusts by calling Storage directly.
