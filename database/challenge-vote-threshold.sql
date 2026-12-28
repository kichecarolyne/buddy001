-- Buddy universal challenge vote qualification rule.
-- Apply AFTER challenge-popularity-voting.sql and challenge-reward-escrow.sql.
-- Standard voting: 7 days. If no public approved entry has 100 valid votes
-- at the end of day 7, voting remains open for one final 48-hour extension.
-- At the end of that extension, a challenge with no 100-vote entry is
-- inconclusive and its funded escrow may be refunded by the platform owner.

begin;

do $$ begin
  if to_regclass('public.challenges') is null
     or to_regclass('public.challenge_submissions') is null
     or to_regclass('public.challenge_votes') is null
     or to_regclass('public.challenge_winners') is null
     or to_regclass('public.challenge_reward_escrows') is null
     or to_regprocedure('public.buddy_is_owner()') is null then
    raise exception 'Apply challenge-popularity-voting.sql and challenge-reward-escrow.sql before challenge-vote-threshold.sql';
  end if;
end $$;

-- Voting window is calculated from the live, server-side valid vote totals.
-- This prevents clients from extending or shortening a voting period.
create or replace function public.buddy_cast_challenge_vote(p_submission_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_challenge uuid;
  v_owner uuid;
  v_status text;
  v_consent boolean;
  v_visibility text;
  v_ends timestamptz;
  v_max_votes bigint;
  v_close_at timestamptz;
begin
  if v_user is null or not public.buddy_member_is_active() then
    raise exception 'Sign in with an active Buddy account to vote' using errcode='42501';
  end if;
  if not exists (select 1 from auth.users u where u.id=v_user and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) then
    raise exception 'Verify your email address or phone number before voting' using errcode='42501';
  end if;
  select cs.challenge_id,cs.user_id,cs.review_status,cs.publish_consent,cs.visibility,c.ends_at
    into v_challenge,v_owner,v_status,v_consent,v_visibility,v_ends
  from public.challenge_submissions cs join public.challenges c on c.id=cs.challenge_id
  where cs.id=p_submission_id and c.status in ('active','closed');
  if not found then raise exception 'Approved challenge entry not found'; end if;
  if v_status <> 'approved' or not v_consent or v_visibility <> 'public' then
    raise exception 'Only approved entries shared publicly by their owner can receive votes';
  end if;
  if v_owner=v_user then raise exception 'You cannot vote for your own entry' using errcode='42501'; end if;
  if v_ends is null then raise exception 'This challenge needs an end date before voting can open'; end if;
  if now() < v_ends then raise exception 'Voting has not opened yet'; end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=v_challenge) then
    raise exception 'The winner has already been finalized';
  end if;

  select coalesce(max(t.vote_count),0) into v_max_votes
  from (
    select count(v.id)::bigint as vote_count
    from public.challenge_submissions s
    left join public.challenge_votes v on v.submission_id=s.id and v.challenge_id=s.challenge_id
    where s.challenge_id=v_challenge and s.review_status='approved'
      and s.publish_consent=true and s.visibility='public'
    group by s.id
  ) t;
  v_close_at := v_ends + interval '7 days';
  if now() >= v_close_at and v_max_votes < 100 then
    v_close_at := v_ends + interval '9 days';
  end if;
  if now() >= v_close_at then raise exception 'Voting is closed'; end if;

  insert into public.challenge_votes(challenge_id,submission_id,voter_id)
  values(v_challenge,p_submission_id,v_user)
  on conflict (challenge_id,voter_id) do update
    set submission_id=excluded.submission_id,updated_at=now();
end $$;

create or replace function public.buddy_remove_challenge_vote(p_challenge_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_ends timestamptz;
  v_max_votes bigint;
  v_close_at timestamptz;
begin
  if (select auth.uid()) is null then raise exception 'Sign in to manage your vote' using errcode='42501'; end if;
  select c.ends_at into v_ends from public.challenges c where c.id=p_challenge_id;
  if not found or v_ends is null then raise exception 'Challenge voting period not found'; end if;
  select coalesce(max(t.vote_count),0) into v_max_votes
  from (
    select count(v.id)::bigint as vote_count
    from public.challenge_submissions s
    left join public.challenge_votes v on v.submission_id=s.id and v.challenge_id=s.challenge_id
    where s.challenge_id=p_challenge_id and s.review_status='approved'
      and s.publish_consent=true and s.visibility='public'
    group by s.id
  ) t;
  v_close_at := v_ends + interval '7 days';
  if now() >= v_close_at and v_max_votes < 100 then v_close_at := v_ends + interval '9 days'; end if;
  delete from public.challenge_votes v
  where v.challenge_id=p_challenge_id and v.voter_id=(select auth.uid())
    and now() >= v_ends and now() < v_close_at
    and not exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id);
end $$;

-- Preserve the existing gallery return signature for frontend compatibility.
-- voting_ends_at reports the 7-day close, or the 9-day close if the threshold
-- was not met by the end of the standard window.
create or replace function public.buddy_challenge_voting_gallery(p_challenge_id uuid)
returns table(submission_id uuid,submitter_id uuid,caption text,storage_path text,
  submitted_at timestamptz,vote_count bigint,my_vote boolean,challenge_title text,
  voting_starts_at timestamptz,voting_ends_at timestamptz,voting_open boolean,
  winner_submission_id uuid)
language sql stable security definer set search_path = '' as $$
  with eligible as (
    select cs.id,cs.user_id,cs.caption,cs.storage_path,cs.created_at,
      count(v.id)::bigint as votes,
      coalesce(bool_or(v.voter_id=(select auth.uid())),false) as mine
    from public.challenge_submissions cs
    left join public.challenge_votes v on v.challenge_id=cs.challenge_id and v.submission_id=cs.id
    where cs.challenge_id=p_challenge_id and cs.review_status='approved'
      and cs.publish_consent=true and cs.visibility='public'
    group by cs.id,cs.user_id,cs.caption,cs.storage_path,cs.created_at
  ), totals as (
    select coalesce(max(e.votes),0)::bigint as max_votes from eligible e
  ), challenge_data as (
    select c.id,c.title,c.ends_at,
      case when now() >= c.ends_at + interval '7 days' and t.max_votes < 100
        then c.ends_at + interval '9 days'
        else c.ends_at + interval '7 days' end as closes_at
    from public.challenges c cross join totals t where c.id=p_challenge_id
  )
  select e.id,e.user_id,e.caption,e.storage_path,e.created_at,e.votes,e.mine,
    c.title,c.ends_at,c.closes_at,
    (c.ends_at is not null and now() >= c.ends_at and now() < c.closes_at
      and not exists(select 1 from public.challenge_winners w where w.challenge_id=c.id)),
    (select w.submission_id from public.challenge_winners w where w.challenge_id=c.id)
  from eligible e cross join challenge_data c
  order by e.votes desc,e.created_at asc
$$;

-- The owner can finalize only when the leading eligible entry has at least
-- 100 valid votes. A below-threshold challenge receives the one-time 48-hour
-- extension; after that it is inconclusive and must be refunded, not awarded.
create or replace function public.buddy_owner_finalize_challenge_winner(p_challenge_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_ends timestamptz;
  v_submission uuid;
  v_user uuid;
  v_votes bigint;
  v_reward bigint;
  v_escrow_status text;
begin
  if v_actor is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy owner may finalize challenge winners' using errcode='42501';
  end if;
  select c.ends_at into v_ends from public.challenges c where c.id=p_challenge_id for update;
  if not found then raise exception 'Challenge not found'; end if;
  if v_ends is null or now() < v_ends + interval '7 days' then
    raise exception 'The standard seven-day voting period has not ended';
  end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then
    select w.submission_id into v_submission from public.challenge_winners w where w.challenge_id=p_challenge_id;
    return v_submission;
  end if;
  select e.amount,e.status into v_reward,v_escrow_status
    from public.challenge_reward_escrows e where e.challenge_id=p_challenge_id for update;
  if not found or v_escrow_status <> 'funded' then
    raise exception 'This challenge does not have an available funded prize escrow';
  end if;
  select cs.id,cs.user_id,count(v.id)::bigint into v_submission,v_user,v_votes
  from public.challenge_submissions cs
  left join public.challenge_votes v on v.submission_id=cs.id and v.challenge_id=cs.challenge_id
  where cs.challenge_id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id,cs.user_id,cs.created_at
  order by count(v.id) desc,cs.created_at asc limit 1;
  if v_submission is null then
    raise exception 'No eligible public approved entries. The challenge is inconclusive; refund its escrow after the extension.';
  end if;
  if coalesce(v_votes,0) < 100 then
    if now() < v_ends + interval '9 days' then
      raise exception 'No entry has reached 100 valid votes. Voting is extended once for 48 hours, until %.',v_ends + interval '9 days';
    end if;
    raise exception 'No entry reached the minimum 100 valid votes after the 48-hour extension. The challenge is inconclusive; refund its escrow.';
  end if;
  insert into public.challenge_winners(challenge_id,submission_id,winner_id,vote_count,reward_coins,finalized_by)
    values(p_challenge_id,v_submission,v_user,v_votes,v_reward,v_actor);
  if v_reward > 0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
      values(v_user,v_reward,'challenge_escrow_release',p_challenge_id);
  end if;
  update public.challenge_reward_escrows set status='released',settled_at=now(),
    settlement_reference=v_submission,settlement_note='Released to 100-vote-qualified popularity winner'
    where challenge_id=p_challenge_id;
  return v_submission;
end $$;

-- A funded challenge with entries may be refunded only after the full 7+2 day
-- voting window if it has no 100-vote-qualified winner.
create or replace function public.buddy_owner_refund_challenge_escrow(
  p_challenge_id uuid,p_reason text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_funder uuid;
  v_amount bigint;
  v_status text;
  v_ends timestamptz;
  v_submission_count bigint;
  v_max_votes bigint;
begin
  if v_actor is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy owner may refund challenge escrow' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_reason,''))) < 8 then raise exception 'Provide a refund reason of at least eight characters'; end if;
  select e.funded_by,e.amount,e.status,c.ends_at
    into v_funder,v_amount,v_status,v_ends
  from public.challenge_reward_escrows e join public.challenges c on c.id=e.challenge_id
  where e.challenge_id=p_challenge_id for update of e,c;
  if not found then raise exception 'Challenge escrow not found'; end if;
  if v_status='refunded' then return; end if;
  if v_status <> 'funded' then raise exception 'Only funded escrow can be refunded'; end if;
  select count(*) into v_submission_count from public.challenge_submissions s where s.challenge_id=p_challenge_id;
  if v_submission_count > 0 and (v_ends is null or now() < v_ends + interval '9 days') then
    raise exception 'A challenge with submissions can be refunded only after the seven-day vote plus 48-hour extension';
  end if;
  select coalesce(max(t.vote_count),0) into v_max_votes
  from (
    select count(v.id)::bigint as vote_count
    from public.challenge_submissions s
    left join public.challenge_votes v on v.submission_id=s.id and v.challenge_id=s.challenge_id
    where s.challenge_id=p_challenge_id and s.review_status='approved'
      and s.publish_consent=true and s.visibility='public'
    group by s.id
  ) t;
  if v_max_votes >= 100 then
    raise exception 'At least one entry qualified with 100 valid votes. Finalize the winner instead of refunding the prize';
  end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then
    raise exception 'A finalized winner prevents refund';
  end if;
  if v_amount > 0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
      values(v_funder,v_amount,'challenge_escrow_refund',p_challenge_id);
  end if;
  update public.challenge_reward_escrows set status='refunded',settled_at=now(),
    settlement_note=btrim(p_reason) where challenge_id=p_challenge_id;
  update public.challenges set status='closed' where id=p_challenge_id;
end $$;

revoke all on function public.buddy_cast_challenge_vote(uuid) from public,anon;
revoke all on function public.buddy_remove_challenge_vote(uuid) from public,anon;
revoke all on function public.buddy_challenge_voting_gallery(uuid) from public,anon;
revoke all on function public.buddy_owner_finalize_challenge_winner(uuid) from public,anon;
revoke all on function public.buddy_owner_refund_challenge_escrow(uuid,text) from public,anon;
grant execute on function public.buddy_cast_challenge_vote(uuid) to authenticated;
grant execute on function public.buddy_remove_challenge_vote(uuid) to authenticated;
grant execute on function public.buddy_challenge_voting_gallery(uuid) to authenticated;
grant execute on function public.buddy_owner_finalize_challenge_winner(uuid) to authenticated;
grant execute on function public.buddy_owner_refund_challenge_escrow(uuid,text) to authenticated;

notify pgrst,'reload schema';
commit;
