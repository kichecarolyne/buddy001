-- Buddy public challenge entries: one entry per participant per challenge.
-- Apply AFTER challenge-voting-hardening.sql and all earlier challenge migrations.
-- New submissions are immediately public and eligible for community voting.
-- Existing private submissions are deliberately left unchanged: they were submitted
-- under an earlier privacy notice and should only be made public with submitter consent.

begin;

do $$
begin
  if to_regclass('public.challenge_submissions') is null
     or to_regclass('public.challenge_participants') is null
     or to_regclass('public.challenges') is null
     or to_regclass('storage.objects') is null then
    raise exception 'Apply the challenge schema and challenge-submission-storage.sql before this migration';
  end if;

  if exists (
    select 1
    from public.challenge_submissions
    group by challenge_id, user_id
    having count(*) > 1
  ) then
    raise exception 'Duplicate challenge submissions exist. Resolve duplicates per challenge and participant, then rerun this migration.';
  end if;
end $$;

-- The unique index is the final protection against duplicate submissions,
-- including simultaneous uploads from multiple tabs or devices.
create unique index if not exists buddy_one_submission_per_participant_per_challenge
  on public.challenge_submissions (challenge_id, user_id);

-- Replace old pending/private insert policies with an immediate-public insert rule.
drop policy if exists "Owners can submit own challenge" on public.challenge_submissions;
drop policy if exists "Buddy members submit pending private entries" on public.challenge_submissions;
drop policy if exists "Buddy submission insert fence" on public.challenge_submissions;
drop policy if exists "Buddy participants submit one public challenge entry" on public.challenge_submissions;
drop policy if exists "Buddy public challenge entry insert fence" on public.challenge_submissions;

create policy "Buddy participants submit one public challenge entry"
  on public.challenge_submissions for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and review_status = 'approved'
    and publish_consent = true
    and visibility = 'public'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
    and (
      storage_path is null
      or split_part(storage_path, '/', 1) = (select auth.uid())::text
    )
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_submissions.challenge_id
        and c.status = 'active'
        and (c.starts_at is null or c.starts_at <= now())
        and (c.ends_at is null or c.ends_at > now())
    )
    and exists (
      select 1 from public.challenge_participants cp
      where cp.challenge_id = challenge_submissions.challenge_id
        and cp.user_id = (select auth.uid())
    )
  );

-- Restrictive fence ensures no other permissive INSERT policy can bypass these rules.
create policy "Buddy public challenge entry insert fence"
  on public.challenge_submissions as restrictive for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and review_status = 'approved'
    and publish_consent = true
    and visibility = 'public'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
    and (
      storage_path is null
      or split_part(storage_path, '/', 1) = (select auth.uid())::text
    )
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_submissions.challenge_id
        and c.status = 'active'
        and (c.starts_at is null or c.starts_at <= now())
        and (c.ends_at is null or c.ends_at > now())
    )
    and exists (
      select 1 from public.challenge_participants cp
      where cp.challenge_id = challenge_submissions.challenge_id
        and cp.user_id = (select auth.uid())
    )
  );

-- Keep the bucket private. Authenticated viewers may receive short-lived signed
-- URLs only for objects linked to public, approved challenge submissions.
drop policy if exists "Members can view public challenge submission media" on storage.objects;
create policy "Members can view public challenge submission media"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'buddy-challenge-submissions'
    and exists (
      select 1
      from public.challenge_submissions cs
      where cs.storage_path = storage.objects.name
        and cs.review_status = 'approved'
        and cs.publish_consent = true
        and cs.visibility = 'public'
    )
  );

-- The existing gallery/vote RPCs already filter for approved public entries.
-- Immediate-public inserts now satisfy those filters; vote limits, self-vote
-- prevention, verified-member checks, and voting windows remain unchanged.

notify pgrst, 'reload schema';
commit;
