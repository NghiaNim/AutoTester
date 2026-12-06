-- Hosted app schema: tables, row-level security, job queue functions, storage.

create table public.courses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  course_id uuid not null references public.courses (id) on delete cascade,
  kind text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'stopped')),
  attempts integer not null default 0,
  lines jsonb not null default '[]'::jsonb,
  error text,
  spent_usd numeric not null default 0,
  cap_usd numeric,
  input jsonb not null default '{}'::jsonb,
  claimed_by text,
  heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table public.attempts (
  course_id uuid not null references public.courses (id) on delete cascade,
  mock_n integer not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  started_at timestamptz not null default now(),
  deadline timestamptz not null,
  extra_time boolean not null default false,
  time_up_at timestamptz,
  primary key (course_id, mock_n)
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

create index jobs_status_created_idx on public.jobs (status, created_at);
create index jobs_user_course_idx on public.jobs (user_id, course_id);
create index courses_user_idx on public.courses (user_id);

alter table public.courses enable row level security;
alter table public.jobs enable row level security;
alter table public.attempts enable row level security;
alter table public.spend enable row level security;
alter table public.llm_cache enable row level security;

-- Owner policies: a user sees and changes only their own rows.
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
create policy jobs_owner_insert on public.jobs for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy jobs_owner_update on public.jobs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy jobs_owner_delete on public.jobs for delete to authenticated
  using (user_id = (select auth.uid()));

create policy attempts_owner_select on public.attempts for select to authenticated
  using (user_id = (select auth.uid()));
create policy attempts_owner_insert on public.attempts for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy attempts_owner_update on public.attempts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy attempts_owner_delete on public.attempts for delete to authenticated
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
  n integer;
begin
  with stale as (
    update public.jobs
       set status = case when attempts < 3 then 'queued' else 'failed' end,
           error = case when attempts < 3 then error else 'Worker stopped responding; gave up after 3 attempts' end,
           finished_at = case when attempts < 3 then null else now() end,
           claimed_by = null
     where status = 'running'
       and (heartbeat_at is null or heartbeat_at < now() - interval '2 minutes')
    returning 1
  )
  select count(*) into n from stale;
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

create or replace function public.heartbeat(job uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.jobs set heartbeat_at = now() where id = job and status = 'running';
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

revoke all on function public.requeue_stale_jobs() from public, anon, authenticated;
grant execute on function public.requeue_stale_jobs() to service_role;
revoke all on function public.claim_job(text) from public, anon, authenticated;
grant execute on function public.claim_job(text) to service_role;
revoke all on function public.heartbeat(uuid) from public, anon, authenticated;
grant execute on function public.heartbeat(uuid) to service_role;
revoke all on function public.add_spend(uuid, numeric) from public, anon, authenticated;
grant execute on function public.add_spend(uuid, numeric) to service_role;

-- Private storage bucket; objects live under <user_id>/<course_id>/...
insert into storage.buckets (id, name, public) values ('courses', 'courses', false)
on conflict (id) do update set public = false;

create policy courses_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_update on storage.objects for update to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy courses_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'courses' and (storage.foldername(name))[1] = (select auth.uid())::text);
