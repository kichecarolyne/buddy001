-- Per-entry likes and comments for the public challenge voting gallery.
-- Run once in Supabase SQL Editor after challenge_submissions exists.

begin;

create table if not exists public.challenge_submission_likes (
  submission_id uuid not null references public.challenge_submissions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (submission_id, user_id)
);

create table if not exists public.challenge_submission_comments (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.challenge_submissions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists challenge_submission_comments_entry_created_idx
  on public.challenge_submission_comments (submission_id, created_at);

alter table public.challenge_submission_likes enable row level security;
alter table public.challenge_submission_comments enable row level security;

grant select, insert, delete on public.challenge_submission_likes to authenticated;
grant select, insert on public.challenge_submission_comments to authenticated;

drop policy if exists "Members can view challenge submission likes" on public.challenge_submission_likes;
create policy "Members can view challenge submission likes"
  on public.challenge_submission_likes for select to authenticated
  using (exists (
    select 1 from public.challenge_submissions cs
    where cs.id = challenge_submission_likes.submission_id
      and cs.review_status = 'approved'
      and cs.publish_consent = true
      and cs.visibility = 'public'
  ));

drop policy if exists "Members can like public challenge submissions" on public.challenge_submission_likes;
create policy "Members can like public challenge submissions"
  on public.challenge_submission_likes for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.challenge_submissions cs
      where cs.id = challenge_submission_likes.submission_id
        and cs.review_status = 'approved'
        and cs.publish_consent = true
        and cs.visibility = 'public'
    )
  );

drop policy if exists "Members can unlike own challenge submissions" on public.challenge_submission_likes;
create policy "Members can unlike own challenge submissions"
  on public.challenge_submission_likes for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Members can view comments on public challenge submissions" on public.challenge_submission_comments;
create policy "Members can view comments on public challenge submissions"
  on public.challenge_submission_comments for select to authenticated
  using (exists (
    select 1 from public.challenge_submissions cs
    where cs.id = challenge_submission_comments.submission_id
      and cs.review_status = 'approved'
      and cs.publish_consent = true
      and cs.visibility = 'public'
  ));

drop policy if exists "Members can comment on public challenge submissions" on public.challenge_submission_comments;
create policy "Members can comment on public challenge submissions"
  on public.challenge_submission_comments for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.challenge_submissions cs
      where cs.id = challenge_submission_comments.submission_id
        and cs.review_status = 'approved'
        and cs.publish_consent = true
        and cs.visibility = 'public'
    )
  );

commit;

notify pgrst, 'reload schema';
