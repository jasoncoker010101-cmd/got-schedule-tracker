create table if not exists public.got_user_anime_favorites (
  user_id uuid not null references auth.users(id) on delete cascade,
  anilist_id integer not null,
  anime_title text not null,
  cover_url text,
  title_data jsonb not null default '{}'::jsonb,
  added_at timestamptz not null default now(),
  primary key (user_id, anilist_id)
);
create index if not exists got_user_anime_favorites_user_added_idx on public.got_user_anime_favorites (user_id, added_at desc);
alter table public.got_user_anime_favorites enable row level security;
grant select on public.got_user_anime_favorites to anon, authenticated;
grant insert, update, delete on public.got_user_anime_favorites to authenticated;
create policy "Anime favorites are publicly viewable" on public.got_user_anime_favorites for select to anon, authenticated using (true);
create policy "Users can create their own anime favorites" on public.got_user_anime_favorites for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update their own anime favorites" on public.got_user_anime_favorites for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their own anime favorites" on public.got_user_anime_favorites for delete to authenticated using ((select auth.uid()) = user_id);
