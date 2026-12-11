create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists public.got_public_xp_leaderboard (
  user_id uuid primary key references auth.users(id) on delete cascade,
  total_xp integer not null default 0 check (total_xp >= 0),
  weekly_xp integer not null default 0 check (weekly_xp >= 0),
  week_start date not null default (date_trunc('week', timezone('utc', now()))::date),
  watch_5_count integer not null default 0 check (watch_5_count >= 0),
  watch_20_count integer not null default 0 check (watch_20_count >= 0),
  updated_at timestamptz not null default now()
);

alter table public.got_public_xp_leaderboard enable row level security;
revoke all on public.got_public_xp_leaderboard from anon, authenticated;
grant select on public.got_public_xp_leaderboard to anon, authenticated;
drop policy if exists "XP leaderboard is publicly viewable" on public.got_public_xp_leaderboard;
create policy "XP leaderboard is publicly viewable"
  on public.got_public_xp_leaderboard for select
  to anon, authenticated
  using (true);

create index if not exists got_public_xp_leaderboard_total_xp_idx
  on public.got_public_xp_leaderboard (total_xp desc);
create index if not exists got_public_xp_leaderboard_weekly_xp_idx
  on public.got_public_xp_leaderboard (week_start, weekly_xp desc);

create or replace function private.sync_got_public_xp_leaderboard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  current_week date := date_trunc('week', timezone('utc', now()))::date;
begin
  insert into public.got_public_xp_leaderboard (
    user_id, total_xp, weekly_xp, week_start, watch_5_count, watch_20_count, updated_at
  )
  values (
    new.user_id,
    greatest(new.xp, 0),
    greatest(new.xp, 0),
    current_week,
    case when new.milestone = 'watch_5_minutes' then 1 else 0 end,
    case when new.milestone = 'watch_20_minutes' then 1 else 0 end,
    now()
  )
  on conflict (user_id) do update set
    total_xp = public.got_public_xp_leaderboard.total_xp + greatest(excluded.total_xp, 0),
    weekly_xp = case
      when public.got_public_xp_leaderboard.week_start = excluded.week_start
        then public.got_public_xp_leaderboard.weekly_xp + greatest(excluded.weekly_xp, 0)
      else greatest(excluded.weekly_xp, 0)
    end,
    week_start = excluded.week_start,
    watch_5_count = public.got_public_xp_leaderboard.watch_5_count + excluded.watch_5_count,
    watch_20_count = public.got_public_xp_leaderboard.watch_20_count + excluded.watch_20_count,
    updated_at = now();
  return new;
end;
$$;

revoke all on function private.sync_got_public_xp_leaderboard() from public, anon, authenticated;

drop trigger if exists got_xp_events_sync_leaderboard on public.got_user_anime_xp_events;
create trigger got_xp_events_sync_leaderboard
after insert on public.got_user_anime_xp_events
for each row execute function private.sync_got_public_xp_leaderboard();

insert into public.got_public_xp_leaderboard (
  user_id, total_xp, weekly_xp, week_start, watch_5_count, watch_20_count, updated_at
)
select
  user_id,
  greatest(coalesce(sum(greatest(xp, 0)), 0), 0)::integer,
  greatest(coalesce(sum(greatest(xp, 0)) filter (
    where created_at >= date_trunc('week', timezone('utc', now())) at time zone 'utc'
  ), 0), 0)::integer,
  date_trunc('week', timezone('utc', now()))::date,
  count(*) filter (where milestone = 'watch_5_minutes')::integer,
  count(*) filter (where milestone = 'watch_20_minutes')::integer,
  now()
from public.got_user_anime_xp_events
group by user_id
on conflict (user_id) do update set
  total_xp = excluded.total_xp,
  weekly_xp = excluded.weekly_xp,
  week_start = excluded.week_start,
  watch_5_count = excluded.watch_5_count,
  watch_20_count = excluded.watch_20_count,
  updated_at = now();