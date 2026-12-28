-- Buddy voting hardening: persistent windows, concurrency-safe ballots and 100-vote qualification.
-- Apply AFTER challenge-vote-threshold.sql. Safe to re-run.
begin;

alter table public.challenges
  add column if not exists voting_ends_at timestamptz,
  add column if not exists voting_extended_at timestamptz;

update public.challenges
set voting_ends_at = ends_at + interval '7 days'
where ends_at is not null and voting_ends_at is null;

create or replace function public.buddy_set_challenge_voting_window()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.ends_at is not null and (tg_op = 'INSERT' or old.ends_at is distinct from new.ends_at) then
    new.voting_ends_at := new.ends_at + interval '7 days';
    new.voting_extended_at := null;
  elsif new.ends_at is null then
    new.voting_ends_at := null;
    new.voting_extended_at := null;
  end if;
  return new;
end $$;
drop trigger if exists buddy_challenge_voting_window on public.challenges;
create trigger buddy_challenge_voting_window
before insert or update of ends_at on public.challenges
for each row execute function public.buddy_set_challenge_voting_window();

-- Locks the challenge row so concurrent votes cannot race the close/extension decision.
create or replace function public.buddy_ensure_challenge_voting_window(p_challenge_id uuid)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_ends timestamptz;
  v_voting_ends timestamptz;
  v_extended timestamptz;
  v_max_votes bigint;
begin
  select c.ends_at,c.voting_ends_at,c.voting_extended_at
    into v_ends,v_voting_ends,v_extended
  from public.challenges c where c.id=p_challenge_id for update;
  if not found then raise exception 'Challenge not found'; end if;
  if v_ends is null then raise exception 'Challenge end date is not configured'; end if;
  if v_voting_ends is null then
    v_voting_ends := v_ends + interval '7 days';
    update public.challenges set voting_ends_at=v_voting_ends where id=p_challenge_id;
  end if;
  if now() >= v_ends + interval '7 days' and v_extended is null then
    select coalesce(max(x.vote_count),0) into v_max_votes
    from (
      select count(v.id)::bigint vote_count
      from public.challenge_submissions s
      left join public.challenge_votes v on v.challenge_id=s.challenge_id and v.submission_id=s.id
      where s.challenge_id=p_challenge_id and s.review_status='approved'
        and s.publish_consent=true and s.visibility='public'
      group by s.id
    ) x;
    if v_max_votes < 100 then
      v_voting_ends := v_ends + interval '9 days';
      update public.challenges
      set voting_ends_at=v_voting_ends,voting_extended_at=now()
      where id=p_challenge_id;
    end if;
  end if;
  return v_voting_ends;
end $$;

create or replace function public.buddy_cast_challenge_vote(p_submission_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_challenge uuid;
  v_owner uuid;
  v_status text;
  v_consent boolean;
  v_visibility text;
  v_challenge_status text;
  v_ends timestamptz;
  v_voting_ends timestamptz;
begin
  if v_user is null or not public.buddy_member_is_active() then
    raise exception 'Sign in with an active Buddy account to vote' using errcode='42501';
  end if;
  if not exists(select 1 from auth.users u where u.id=v_user and (u.email_confirmed_at is not null or u.phone_confirmed_at is not null)) then
    raise exception 'Verify your email address or phone number before voting' using errcode='42501';
  end if;
  select cs.challenge_id,cs.user_id,cs.review_status,cs.publish_consent,cs.visibility,c.status,c.ends_at
    into v_challenge,v_owner,v_status,v_consent,v_visibility,v_challenge_status,v_ends
  from public.challenge_submissions cs join public.challenges c on c.id=cs.challenge_id
  where cs.id=p_submission_id;
  if not found then raise exception 'Challenge entry not found'; end if;
  perform 1 from public.challenges c where c.id=v_challenge for update;
  select cs.user_id,cs.review_status,cs.publish_consent,cs.visibility,c.status,c.ends_at
    into v_owner,v_status,v_consent,v_visibility,v_challenge_status,v_ends
  from public.challenge_submissions cs join public.challenges c on c.id=cs.challenge_id
  where cs.id=p_submission_id and cs.challenge_id=v_challenge;
  if not found then raise exception 'Challenge entry is no longer available'; end if;
  if v_status <> 'approved' or not v_consent or v_visibility <> 'public' then
    raise exception 'Only approved entries shared publicly by their owner can receive votes';
  end if;
  if v_owner=v_user then raise exception 'You cannot vote for your own entry' using errcode='42501'; end if;
  if v_challenge_status not in ('active','closed') then raise exception 'This challenge is not open for voting'; end if;
  if v_ends is null or now() < v_ends then raise exception 'Voting has not opened yet'; end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=v_challenge) then
    raise exception 'The winner has already been finalized';
  end if;
  v_voting_ends := public.buddy_ensure_challenge_voting_window(v_challenge);
  if now() >= v_voting_ends then raise exception 'Voting is closed'; end if;
  insert into public.challenge_votes(challenge_id,submission_id,voter_id)
  values(v_challenge,p_submission_id,v_user)
  on conflict (challenge_id,voter_id) do update
    set submission_id=excluded.submission_id,updated_at=now();
end $$;

create or replace function public.buddy_remove_challenge_vote(p_challenge_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_ends timestamptz;
  v_voting_ends timestamptz;
begin
  if v_user is null then raise exception 'Sign in to manage your vote' using errcode='42501'; end if;
  v_voting_ends := public.buddy_ensure_challenge_voting_window(p_challenge_id);
  select c.ends_at into v_ends from public.challenges c where c.id=p_challenge_id;
  if now() < v_ends or now() >= v_voting_ends then raise exception 'Your vote can only be changed or removed while voting is open'; end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then raise exception 'The winner has already been finalized'; end if;
  delete from public.challenge_votes where challenge_id=p_challenge_id and voter_id=v_user;
end $$;

-- Read-only gallery: identities of voters are never exposed; only aggregates and own-vote state.
create or replace function public.buddy_challenge_voting_gallery(p_challenge_id uuid)
returns table(submission_id uuid,submitter_id uuid,caption text,storage_path text,
  submitted_at timestamptz,vote_count bigint,my_vote boolean,challenge_title text,
  voting_starts_at timestamptz,voting_ends_at timestamptz,voting_open boolean,
  winner_submission_id uuid)
language sql stable security definer set search_path = '' as $$
  select cs.id,cs.user_id,cs.caption,cs.storage_path,cs.created_at,count(v.id)::bigint,
    coalesce(bool_or(v.voter_id=(select auth.uid())),false),c.title,c.ends_at,
    coalesce(c.voting_ends_at,c.ends_at+interval '7 days'),
    (c.ends_at is not null and now()>=c.ends_at
      and now()<coalesce(c.voting_ends_at,c.ends_at+interval '7 days')
      and not exists(select 1 from public.challenge_winners w where w.challenge_id=c.id)),
    (select w.submission_id from public.challenge_winners w where w.challenge_id=c.id)
  from public.challenges c join public.challenge_submissions cs on cs.challenge_id=c.id
  left join public.challenge_votes v on v.challenge_id=c.id and v.submission_id=cs.id
  where c.id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id,cs.user_id,cs.caption,cs.storage_path,cs.created_at,c.id,c.title,c.ends_at,c.voting_ends_at
  order by count(v.id) desc,cs.created_at asc
$$;

-- Finalization waits for the persisted voting deadline, requires 100 votes, and pays once from escrow.
create or replace function public.buddy_owner_finalize_challenge_winner(p_challenge_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_ends timestamptz;
  v_voting_ends timestamptz;
  v_submission uuid;
  v_user uuid;
  v_votes bigint;
  v_reward bigint;
  v_escrow_status text;
begin
  if v_actor is null or not public.buddy_is_owner() then raise exception 'Only the Buddy owner may finalize challenge winners' using errcode='42501'; end if;
  perform 1 from public.challenges c where c.id=p_challenge_id for update;
  select c.ends_at,c.voting_ends_at into v_ends,v_voting_ends from public.challenges c where c.id=p_challenge_id;
  if not found then raise exception 'Challenge not found'; end if;
  v_voting_ends := public.buddy_ensure_challenge_voting_window(p_challenge_id);
  if now() < v_voting_ends then raise exception 'The voting period is still open until %',v_voting_ends; end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then
    select w.submission_id into v_submission from public.challenge_winners w where w.challenge_id=p_challenge_id;
    return v_submission;
  end if;
  select e.amount,e.status into v_reward,v_escrow_status from public.challenge_reward_escrows e where e.challenge_id=p_challenge_id for update;
  if not found or v_escrow_status<>'funded' then raise exception 'This challenge does not have an available funded prize escrow'; end if;
  select cs.id,cs.user_id,count(v.id)::bigint into v_submission,v_user,v_votes
  from public.challenge_submissions cs left join public.challenge_votes v
    on v.challenge_id=cs.challenge_id and v.submission_id=cs.id
  where cs.challenge_id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id,cs.user_id,cs.created_at
  order by count(v.id) desc,cs.created_at asc limit 1;
  if v_submission is null then raise exception 'No eligible public approved entries. Refund the escrow after the voting period'; end if;
  if coalesce(v_votes,0)<100 then raise exception 'No entry reached the minimum 100 valid votes. This challenge is inconclusive and its escrow must be refunded'; end if;
  insert into public.challenge_winners(challenge_id,submission_id,winner_id,vote_count,reward_coins,finalized_by)
  values(p_challenge_id,v_submission,v_user,v_votes,v_reward,v_actor);
  if v_reward>0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
    values(v_user,v_reward,'challenge_escrow_release',p_challenge_id);
  end if;
  update public.challenge_reward_escrows set status='released',settled_at=now(),
    settlement_reference=v_submission,settlement_note='Released to 100-vote-qualified popularity winner'
  where challenge_id=p_challenge_id and status='funded';
  if not found then raise exception 'Prize escrow was already settled'; end if;
  return v_submission;
end $$;

-- Refund only after voting closes, and only if no entry qualified.
create or replace function public.buddy_owner_refund_challenge_escrow(p_challenge_id uuid,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_funder uuid; v_amount bigint; v_status text; v_ends timestamptz;
  v_voting_ends timestamptz; v_max_votes bigint;
begin
  if v_actor is null or not public.buddy_is_owner() then raise exception 'Only the Buddy owner may refund challenge escrow' using errcode='42501'; end if;
  if length(btrim(coalesce(p_reason,'')))<8 then raise exception 'Provide a refund reason of at least eight characters'; end if;
  perform 1 from public.challenges c where c.id=p_challenge_id for update;
  v_voting_ends := public.buddy_ensure_challenge_voting_window(p_challenge_id);
  select e.funded_by,e.amount,e.status,c.ends_at into v_funder,v_amount,v_status,v_ends
  from public.challenge_reward_escrows e join public.challenges c on c.id=e.challenge_id
  where e.challenge_id=p_challenge_id for update of e,c;
  if not found then raise exception 'Challenge escrow not found'; end if;
  if v_status='refunded' then return; end if;
  if v_status<>'funded' then raise exception 'Only funded escrow can be refunded'; end if;
  if now()<v_voting_ends then raise exception 'Refund is available only after the voting period closes'; end if;
  select coalesce(max(x.vote_count),0) into v_max_votes from (
    select count(v.id)::bigint vote_count from public.challenge_submissions s
    left join public.challenge_votes v on v.challenge_id=s.challenge_id and v.submission_id=s.id
    where s.challenge_id=p_challenge_id and s.review_status='approved'
      and s.publish_consent=true and s.visibility='public' group by s.id
  ) x;
  if v_max_votes>=100 then raise exception 'An entry qualified with 100 votes. Finalize the winner instead'; end if;
  if exists(select 1 from public.challenge_winners w where w.challenge_id=p_challenge_id) then raise exception 'A finalized winner prevents refund'; end if;
  if v_amount>0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
    values(v_funder,v_amount,'challenge_escrow_refund',p_challenge_id);
  end if;
  update public.challenge_reward_escrows set status='refunded',settled_at=now(),settlement_note=btrim(p_reason)
  where challenge_id=p_challenge_id and status='funded';
  if not found then raise exception 'Prize escrow was already settled'; end if;
  update public.challenges set status='closed' where id=p_challenge_id;
end $$;

revoke all on function public.buddy_ensure_challenge_voting_window(uuid) from public,anon;
grant execute on function public.buddy_ensure_challenge_voting_window(uuid) to authenticated;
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
