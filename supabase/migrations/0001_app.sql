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

create index jobs_status_created_idx on public.jobs (status, created_at);
create index jobs_user_course_idx on public.jobs (user_id, course_id);
-- One queued or running job per course: two simultaneous starts cannot both queue.
create unique index jobs_one_active_per_course on public.jobs (course_id) where status in ('queued', 'running');
create index courses_user_idx on public.courses (user_id);
create index delete_requests_requested_idx on public.delete_requests (requested_at);

alter table public.courses enable row level security;
alter table public.jobs enable row level security;
alter table public.attempts enable row level security;
alter table public.spend enable row level security;
alter table public.llm_cache enable row level security;
alter table public.delete_requests enable row level security;

-- Owner policies. Courses are user-writable; jobs, attempts and spend are select-only
-- for users and written by the server with the service key.
create policy courses_owner_select on public.courses for select to authenticated
  using (user_id = (select auth.uid()));
create policy courses_owner_insert on public.courses for insert to authenticated
  with check (user_id = (select auth.uid()));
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
    select j.id, j.user_id, greatest(j.reserved_usd - j.spent_usd, 0) as refund
      from public.jobs j
     where j.status = 'running'
       and (j.heartbeat_at is null or j.heartbeat_at < now() - interval '2 minutes')
       for update skip locked
  loop
    -- Give back the part of a dead worker's reservation it had not reported as spent.
    if stale.refund > 0 then
      update public.spend set total_usd = greatest(total_usd - stale.refund, 0) where user_id = stale.user_id;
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
    select j.id, j.user_id, greatest(j.reserved_usd - j.spent_usd, 0) as refund
      from public.jobs j
     where j.id = job and j.claimed_by = worker and j.status = 'running'
       and finish_job.status in ('done', 'failed', 'stopped')
       for update
  ), finished as (
    update public.jobs j
       set status = finish_job.status, error = finish_job.error, finished_at = now(), reserved_usd = 0
      from target t
     where j.id = t.id
    returning t.user_id, t.refund
  ), refunded as (
    update public.spend s
       set total_usd = greatest(s.total_usd - f.refund, 0)
      from finished f
     where s.user_id = f.user_id and f.refund > 0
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

-- Checks the cap and adds the amount in one statement; false when it would pass the cap.
create or replace function public.reserve_spend(u uuid, usd numeric, cap numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.spend as s (user_id, total_usd)
  select u, usd where usd <= cap
  on conflict (user_id) do update set total_usd = s.total_usd + excluded.total_usd
    where s.total_usd + excluded.total_usd <= cap;
  get diagnostics n = row_count;
  return n > 0;
end;
$$;

-- Reserves `usd` of the job owner's cap for a job this worker holds, and records it on the job; false past the cap.
create or replace function public.reserve_spend_for_job(job uuid, worker text, usd numeric, cap numeric)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid;
  n integer;
begin
  select j.user_id into owner from public.jobs j
   where j.id = job and j.claimed_by = worker and j.status = 'running'
   for update;
  if owner is null or usd < 0 then
    return false;
  end if;
  insert into public.spend as s (user_id, total_usd)
  select owner, usd where usd <= cap
  on conflict (user_id) do update set total_usd = s.total_usd + excluded.total_usd
    where s.total_usd + excluded.total_usd <= cap;
  get diagnostics n = row_count;
  if n = 0 then
    return false;
  end if;
  update public.jobs j set reserved_usd = j.reserved_usd + usd where j.id = job;
  return true;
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
begin
  select j.user_id, j.reserved_usd into owner, reserved from public.jobs j
   where j.id = job and j.claimed_by = worker and j.reserved_usd > 0
   for update;
  if owner is null then
    return false;
  end if;
  update public.spend set total_usd = greatest(total_usd + (actual - reserved), 0) where user_id = owner;
  update public.jobs j set reserved_usd = 0, spent_usd = actual where j.id = job;
  return true;
end;
$$;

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
revoke all on function public.reserve_spend(uuid, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_spend(uuid, numeric, numeric) to service_role;
revoke all on function public.reserve_spend_for_job(uuid, text, numeric, numeric) from public, anon, authenticated;
grant execute on function public.reserve_spend_for_job(uuid, text, numeric, numeric) to service_role;
revoke all on function public.settle_job_spend(uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.settle_job_spend(uuid, text, numeric) to service_role;

-- Table privileges: users cannot write jobs, attempts or spend, and never touch llm_cache or delete_requests.
revoke insert, update, delete on public.jobs from authenticated, anon;
revoke insert, update, delete on public.attempts from authenticated, anon;
revoke insert, update, delete on public.spend from authenticated, anon;
revoke all on public.llm_cache from anon, authenticated;
revoke all on public.delete_requests from anon, authenticated;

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
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_update on storage.objects for update to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
