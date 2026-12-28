-- Buddy comment management: post comments, challenge comments, and community discussion comments.
-- Run after database/schema.sql and database/phase2.sql.

create extension if not exists pgcrypto;

-- Challenges have their own comment thread, separate from challenge submissions.
create table if not exists public.challenge_comments (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.challenge_comments enable row level security;
alter table public.discussion_comments enable row level security;
alter table public.post_comments enable row level security;

grant select, insert, update, delete on public.challenge_comments to authenticated;
grant select, insert, update, delete on public.discussion_comments to authenticated;
grant select, insert, update, delete on public.post_comments to authenticated;

-- Challenge comment access: authenticated members can read; only the author can change their own comment.
drop policy if exists "Authenticated can read challenge comments" on public.challenge_comments;
create policy "Authenticated can read challenge comments" on public.challenge_comments
  for select to authenticated using (true);
drop policy if exists "Members can add challenge comments" on public.challenge_comments;
create policy "Members can add challenge comments" on public.challenge_comments
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "Authors can edit challenge comments" on public.challenge_comments;
create policy "Authors can edit challenge comments" on public.challenge_comments
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "Authors can delete challenge comments" on public.challenge_comments;
create policy "Authors can delete challenge comments" on public.challenge_comments
  for delete to authenticated using (user_id = auth.uid());

-- Community contribution comments: add owner-only edit and delete policies.
drop policy if exists "Authors can edit discussion comments" on public.discussion_comments;
create policy "Authors can edit discussion comments" on public.discussion_comments
  for update to authenticated using (author_id = auth.uid()) with check (author_id = auth.uid());
drop policy if exists "Authors can delete discussion comments" on public.discussion_comments;
create policy "Authors can delete discussion comments" on public.discussion_comments
  for delete to authenticated using (author_id = auth.uid());

-- Post comments already have equivalent policies in phase2.sql; recreate them here so this
-- migration can safely be applied after earlier project migrations.
drop policy if exists "comments visible on public feed" on public.post_comments;
drop policy if exists "comments visible to signed-in users" on public.post_comments;
create policy "comments visible on public feed" on public.post_comments
  for select to anon, authenticated using (true);
drop policy if exists "members comment as themselves" on public.post_comments;
create policy "members comment as themselves" on public.post_comments
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "members edit own comments" on public.post_comments;
create policy "members edit own comments" on public.post_comments
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "members delete own comments" on public.post_comments;
create policy "members delete own comments" on public.post_comments
  for delete to authenticated using (user_id = auth.uid());

grant select on public.post_comments to anon;
notify pgrst, 'reload schema';
