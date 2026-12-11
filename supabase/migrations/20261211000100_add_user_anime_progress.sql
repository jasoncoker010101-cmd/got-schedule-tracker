create table if not exists public.got_user_anime_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  episode_key text not null,
  anilist_id integer,
  anime_title text not null,
  anime_cover_url text,
  season_number integer,
  episode_number integer not null,
  episode_title text,
  video_id text,
  current_time_seconds integer not null default 0 check (current_time_seconds >= 0),
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  completed boolean not null default false,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (user_id, episode_key),
  constraint got_user_anime_progress_video_id_check check (video_id is null or video_id ~ '^[A-Za-z0-9_-]{11}$')
);
create index if not exists got_user_anime_progress_user_updated_idx on public.got_user_anime_progress (user_id, updated_at desc);
create index if not exists got_user_anime_progress_user_completed_idx on public.got_user_anime_progress (user_id, completed);
alter table public.got_user_anime_progress enable row level security;
grant select on public.got_user_anime_progress to anon, authenticated;
grant insert, update, delete on public.got_user_anime_progress to authenticated;
create policy "Anime progress is publicly viewable" on public.got_user_anime_progress for select to anon, authenticated using (true);
create policy "Users can create their own anime progress" on public.got_user_anime_progress for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their own anime progress" on public.got_user_anime_progress for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their own anime progress" on public.got_user_anime_progress for delete to authenticated using ((select auth.uid()) = user_id);
