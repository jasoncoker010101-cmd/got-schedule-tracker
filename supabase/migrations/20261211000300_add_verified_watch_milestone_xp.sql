alter table public.got_user_anime_progress
  add column if not exists verified_watch_seconds integer not null default 0
    check (verified_watch_seconds >= 0),
  add column if not exists completed_at timestamptz;

create table if not exists public.got_user_anime_xp_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  episode_key text not null,
  milestone text not null check (milestone in ('watch_5_minutes','watch_20_minutes','episode_completed')),
  xp integer not null check (xp > 0),
  anime_title text not null,
  created_at timestamptz not null default now(),
  constraint got_user_anime_xp_events_once unique (user_id, episode_key, milestone)
);
create index if not exists got_user_anime_xp_events_user_created_idx
  on public.got_user_anime_xp_events (user_id, created_at desc);
alter table public.got_user_anime_xp_events enable row level security;
grant select on public.got_user_anime_xp_events to authenticated;
grant insert on public.got_user_anime_xp_events to authenticated;
drop policy if exists "Users can read their own XP events" on public.got_user_anime_xp_events;
create policy "Users can read their own XP events"
  on public.got_user_anime_xp_events for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists "Users can award their own XP events" on public.got_user_anime_xp_events;
create policy "Users can award their own XP events"
  on public.got_user_anime_xp_events for insert to authenticated
  with check ((select auth.uid()) = user_id);
