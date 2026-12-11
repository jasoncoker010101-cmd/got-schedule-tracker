create table if not exists public.site_doctor_access_challenges (
  user_id uuid not null references auth.users(id) on delete cascade,
  password_session_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, password_session_id)
);

create table if not exists public.site_doctor_access_grants (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, session_id)
);

alter table public.site_doctor_access_challenges enable row level security;
alter table public.site_doctor_access_grants enable row level security;

revoke all on table public.site_doctor_access_challenges from anon, authenticated;
revoke all on table public.site_doctor_access_grants from anon, authenticated;
grant all on table public.site_doctor_access_challenges to service_role;
grant all on table public.site_doctor_access_grants to service_role;
grant select on table public.site_doctor_access_grants to authenticated;

drop policy if exists "Owner can see own active Site Doctor access grant" on public.site_doctor_access_grants;
create policy "Owner can see own active Site Doctor access grant"
  on public.site_doctor_access_grants for select to authenticated
  using (
    user_id = (select auth.uid())
    and session_id::text = (select auth.jwt() ->> 'session_id')
    and expires_at > now()
  );

drop policy if exists "Site Doctor requires verified email session" on public.site_doctor_issues;
create policy "Site Doctor requires verified email session"
  on public.site_doctor_issues as restrictive for select to authenticated
  using (
    exists (select 1 from public.site_doctor_access_grants g
      where g.user_id = (select auth.uid())
        and g.session_id::text = (select auth.jwt() ->> 'session_id')
        and g.expires_at > now())
  );

drop policy if exists "Site Doctor updates require verified email session" on public.site_doctor_issues;
create policy "Site Doctor updates require verified email session"
  on public.site_doctor_issues as restrictive for update to authenticated
  using (
    exists (select 1 from public.site_doctor_access_grants g
      where g.user_id = (select auth.uid())
        and g.session_id::text = (select auth.jwt() ->> 'session_id')
        and g.expires_at > now())
  )
  with check (
    exists (select 1 from public.site_doctor_access_grants g
      where g.user_id = (select auth.uid())
        and g.session_id::text = (select auth.jwt() ->> 'session_id')
        and g.expires_at > now())
  );

drop policy if exists "Site Doctor run history requires verified email session" on public.site_doctor_runs;
create policy "Site Doctor run history requires verified email session"
  on public.site_doctor_runs as restrictive for select to authenticated
  using (
    exists (select 1 from public.site_doctor_access_grants g
      where g.user_id = (select auth.uid())
        and g.session_id::text = (select auth.jwt() ->> 'session_id')
        and g.expires_at > now())
  );
