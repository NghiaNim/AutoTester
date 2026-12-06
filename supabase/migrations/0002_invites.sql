-- Invite-only access: the addresses the owner has invited on /admin. Admins themselves come from ADMIN_EMAILS (env only),
-- never from this table. Service-only: RLS on, no policies, nothing granted to anon or authenticated.

create table public.invites (
  email_lower text primary key check (email_lower = lower(email_lower) and position('@' in email_lower) > 1),
  note text,
  -- Optional per-user lifetime spend cap (USD, at most 500) that replaces USER_SPEND_CAP_USD for this address.
  cap_usd numeric check (cap_usd is null or (cap_usd > 0 and cap_usd <= 500)),
  invited_by text,
  created_at timestamptz not null default now()
);

alter table public.invites enable row level security;
revoke all on public.invites from anon, authenticated;

-- The invite's cap override for a user, by the user's current email; null when there is none.
create or replace function public.invite_cap_for_user(u uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select i.cap_usd
  from public.invites i
  join auth.users a on i.email_lower = lower(a.email)
  where a.id = u;
$$;

revoke all on function public.invite_cap_for_user(uuid) from public, anon, authenticated;
grant execute on function public.invite_cap_for_user(uuid) to service_role;
