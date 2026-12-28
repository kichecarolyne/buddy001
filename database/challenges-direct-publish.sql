-- Buddy: publish member-created challenges directly (no draft/review stage).
-- Run in Supabase SQL Editor after checking the existing posts/challenges schema.

-- Members may publish active challenges immediately. Reward coins remain zero;
-- Every newly published challenge must include a proposed reward amount of zero or more; this does not credit any wallet.
drop policy if exists "Members can create challenge drafts" on public.challenges;
drop policy if exists "Members can publish active challenges" on public.challenges;
create policy "Members can publish active challenges" on public.challenges
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and status = 'active'
    and reward_coins = 0
    and proposed_reward_coins >= 0
  );

-- The homepage announcement is a normal feed post authored by the challenge creator.
-- Keep this policy narrow: members can only create posts as themselves.
grant insert (user_id, content, media_url, media_type) on public.posts to authenticated;
drop policy if exists "Members can create feed posts" on public.posts;
create policy "Members can create feed posts" on public.posts
  for insert to authenticated
  with check (user_id = auth.uid());

notify pgrst, 'reload schema';
