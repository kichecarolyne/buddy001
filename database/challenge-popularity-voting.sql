-- Buddy popularity-based challenge voting and winner payout.
-- Apply AFTER schema.sql, member_profiles.sql, admin-permissions.sql,
-- challenge-submission-storage.sql, and challenge-review-system.sql.
-- Voting opens when the challenge submission period ends and closes 7 days later.

begin;

do $$ begin
  if to_regclass('public.challenges') is null
     or to_regclass('public.challenge_submissions') is null
     or to_regclass('public.buddy_coin_ledger') is null
     or to_regprocedure('public.buddy_is_owner()') is null then
    raise exception 'Apply challenge, wallet, and admin migrations before challenge-popularity-voting.sql';
  end if;
end $$;

create table if not exists public.challenge_votes (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  submission_id uuid not null references public.challenge_submissions(id) on delete cascade,
  voter_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint buddy_one_vote_per_challenge unique (challenge_id, voter_id)
);
create index if not exists challenge_votes_submission_idx
  on public.challenge_votes(challenge_id, submission_id);

create table if not exists public.challenge_winners (
  challenge_id uuid primary key references public.challenges(id) on delete restrict,
  submission_id uuid not null unique references public.challenge_submissions(id) on delete restrict,
  winner_id uuid not null references auth.users(id) on delete restrict,
  vote_count bigint not null check (vote_count >= 0),
  reward_coins bigint not null check (reward_coins >= 0),
  finalized_by uuid not null references auth.users(id),
  finalized_at timestamptz not null default now()
);

alter table public.challenge_votes enable row level security;
alter table public.challenge_winners enable row level security;
revoke all on public.challenge_votes, public.challenge_winners from public, anon, authenticated;
-- No direct table reads: vote identities remain private. The gallery RPC exposes
-- only aggregate counts and the current member's own vote state.

-- Voting is only available for approved, public entries whose submitter opted in.
create or replace function public.buddy_cast_challenge_vote(p_submission_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_challenge uuid;
  v_owner uuid;
  v_status text;
  v_consent boolean;
  v_visibility text;
  v_starts timestamptz;
  v_ends timestamptz;
begin
  if v_user is null or not public.buddy_member_is_active() then raise exception 'Sign in with an active Buddy account to vote' using errcode='42501'; end if;
  if not exists (select 1 from auth.users u where u.id=v_user and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) then
    raise exception 'Verify your email address or phone number before voting' using errcode='42501';
  end if;
  select cs.challenge_id, cs.user_id, cs.review_status, cs.publish_consent, cs.visibility,
         c.ends_at
    into v_challenge, v_owner, v_status, v_consent, v_visibility, v_ends
  from public.challenge_submissions cs
  join public.challenges c on c.id=cs.challenge_id
  where cs.id=p_submission_id and c.status in ('active','closed');
  if not found then raise exception 'Approved challenge entry not found'; end if;
  if v_status <> 'approved' or not v_consent or v_visibility <> 'public' then
    raise exception 'Only approved entries shared publicly by their owner can receive votes';
  end if;
  if v_owner = v_user then raise exception 'You cannot vote for your own entry' using errcode='42501'; end if;
  if v_ends is null then raise exception 'This challenge needs an end date before voting can open'; end if;
  v_starts := v_ends;
  if now() < v_starts then raise exception 'Voting has not opened yet'; end if;
  if now() >= v_starts + interval '7 days' then raise exception 'Voting is closed'; end if;
  if exists (select 1 from public.challenge_winners w where w.challenge_id=v_challenge) then
    raise exception 'The winner has already been finalized';
  end if;
  insert into public.challenge_votes(challenge_id, submission_id, voter_id)
  values(v_challenge,p_submission_id,v_user)
  on conflict (challenge_id,voter_id) do update
    set submission_id=excluded.submission_id, updated_at=now();
end $$;

create or replace function public.buddy_remove_challenge_vote(p_challenge_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'Sign in to manage your vote' using errcode='42501'; end if;
  delete from public.challenge_votes v
  where v.challenge_id=p_challenge_id and v.voter_id=(select auth.uid())
    and exists (select 1 from public.challenges c where c.id=p_challenge_id
      and c.ends_at is not null and now() >= c.ends_at and now() < c.ends_at + interval '7 days')
    and not exists (select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id);
end $$;

-- Returns only approved, consented, public entries and aggregate vote counts.
create or replace function public.buddy_challenge_voting_gallery(p_challenge_id uuid)
returns table(submission_id uuid, submitter_id uuid, caption text, storage_path text,
              submitted_at timestamptz, vote_count bigint, my_vote boolean,
              challenge_title text, voting_starts_at timestamptz, voting_ends_at timestamptz,
              voting_open boolean, winner_submission_id uuid)
language sql stable security definer set search_path = '' as $$
  select cs.id, cs.user_id, cs.caption, cs.storage_path, cs.created_at,
         count(v.id)::bigint,
         coalesce(bool_or(v.voter_id=(select auth.uid())),false),
         c.title, c.ends_at, c.ends_at + interval '7 days',
         (c.ends_at is not null and now() >= c.ends_at and now() < c.ends_at + interval '7 days'
           and not exists(select 1 from public.challenge_winners w where w.challenge_id=c.id)),
         (select w.submission_id from public.challenge_winners w where w.challenge_id=c.id)
  from public.challenges c
  join public.challenge_submissions cs on cs.challenge_id=c.id
  left join public.challenge_votes v on v.challenge_id=c.id and v.submission_id=cs.id
  where c.id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id, cs.user_id, cs.caption, cs.storage_path, cs.created_at,
           c.id, c.title, c.ends_at
  order by count(v.id) desc, cs.created_at asc
$$;

-- Owner finalizes after the seven-day voting window. Ties are resolved by
-- earliest approved public submission, a deterministic rule disclosed here.
create or replace function public.buddy_owner_finalize_challenge_winner(p_challenge_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_ends timestamptz;
  v_submission uuid;
  v_user uuid;
  v_votes bigint;
  v_reward bigint;
begin
  if v_actor is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy owner may finalize challenge winners' using errcode='42501';
  end if;
  select c.ends_at, coalesce(nullif(c.reward_coins,0),c.proposed_reward_coins,0)
    into v_ends,v_reward from public.challenges c where c.id=p_challenge_id for update;
  if not found then raise exception 'Challenge not found'; end if;
  if v_ends is null or now() < v_ends + interval '7 days' then
    raise exception 'The seven-day voting period has not ended';
  end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then
    select w.submission_id into v_submission from public.challenge_winners w where w.challenge_id=p_challenge_id;
    return v_submission;
  end if;
  select cs.id,cs.user_id,count(v.id)::bigint
    into v_submission,v_user,v_votes
  from public.challenge_submissions cs
  left join public.challenge_votes v on v.submission_id=cs.id and v.challenge_id=cs.challenge_id
  where cs.challenge_id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id,cs.user_id,cs.created_at
  order by count(v.id) desc, cs.created_at asc
  limit 1;
  if v_submission is null then raise exception 'There are no eligible public approved entries'; end if;
  insert into public.challenge_winners(challenge_id,submission_id,winner_id,vote_count,reward_coins,finalized_by)
  values(p_challenge_id,v_submission,v_user,coalesce(v_votes,0),v_reward,v_actor);
  if v_reward > 0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
    values(v_user,v_reward,'challenge_reward',v_submission)
    on conflict (reference_id) where entry_type='challenge_reward' and reference_id is not null do nothing;
  end if;
  return v_submission;
end $$;

revoke all on function public.buddy_cast_challenge_vote(uuid) from public,anon;
revoke all on function public.buddy_remove_challenge_vote(uuid) from public,anon;
revoke all on function public.buddy_challenge_voting_gallery(uuid) from public,anon;
revoke all on function public.buddy_owner_finalize_challenge_winner(uuid) from public,anon;
grant execute on function public.buddy_cast_challenge_vote(uuid) to authenticated;
grant execute on function public.buddy_remove_challenge_vote(uuid) to authenticated;
grant execute on function public.buddy_challenge_voting_gallery(uuid) to authenticated;
grant execute on function public.buddy_owner_finalize_challenge_winner(uuid) to authenticated;

-- Disable the legacy per-submission payout path so popularity contests cannot
-- pay a non-winner through the older owner award RPC. Winner payout is handled
-- atomically by buddy_owner_finalize_challenge_winner().
revoke all on function public.buddy_owner_award_challenge_reward(uuid) from public, anon, authenticated;

-- Allow authenticated members to view media only for approved entries whose
-- submitters explicitly consented to public gallery display.
drop policy if exists "Buddy public approved challenge gallery media" on storage.objects;
create policy "Buddy public approved challenge gallery media" on storage.objects
  for select to authenticated using (
    bucket_id='buddy-challenge-submissions'
    and exists(select 1 from public.challenge_submissions cs
      where cs.storage_path=storage.objects.name
        and cs.review_status='approved' and cs.publish_consent=true and cs.visibility='public')
  );

notify pgrst, 'reload schema';
commit;
