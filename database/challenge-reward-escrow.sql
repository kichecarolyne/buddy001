-- Buddy challenge reward escrow.
-- Apply AFTER schema.sql, wallet-payments.sql, admin-permissions.sql,
-- challenge-review-system.sql, and challenge-popularity-voting.sql.
-- Member-created challenges must reserve their entire advertised prize pool
-- before publication. Escrow funding is an internal ledger reservation (not a
-- second purchase); winner release/refund is atomic and idempotent.

begin;

do $$ begin
  if to_regclass('public.challenges') is null
     or to_regclass('public.buddy_coin_ledger') is null
     or to_regclass('public.challenge_winners') is null
     or to_regprocedure('public.buddy_is_owner()') is null then
    raise exception 'Apply challenge, wallet, admin, and popularity-voting migrations before challenge-reward-escrow.sql';
  end if;
end $$;

create table if not exists public.challenge_reward_escrows (
  challenge_id uuid primary key references public.challenges(id) on delete restrict,
  funded_by uuid not null references auth.users(id) on delete restrict,
  amount bigint not null check (amount >= 0),
  status text not null default 'funded' check (status in ('funded','released','refunded')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  settlement_reference uuid,
  settlement_note text
);

alter table public.challenge_reward_escrows enable row level security;
revoke all on public.challenge_reward_escrows from public, anon, authenticated;
grant select on public.challenge_reward_escrows to authenticated;
drop policy if exists buddy_challenge_escrow_read_owner on public.challenge_reward_escrows;
create policy buddy_challenge_escrow_read_owner
  on public.challenge_reward_escrows for select to authenticated
  using (funded_by = (select auth.uid()) or public.buddy_is_owner());

create unique index if not exists buddy_coin_ledger_one_challenge_escrow_fund
  on public.buddy_coin_ledger(reference_id)
  where entry_type = 'challenge_escrow_fund' and reference_id is not null;
create unique index if not exists buddy_coin_ledger_one_challenge_escrow_release
  on public.buddy_coin_ledger(reference_id)
  where entry_type = 'challenge_escrow_release' and reference_id is not null;
create unique index if not exists buddy_coin_ledger_one_challenge_escrow_refund
  on public.buddy_coin_ledger(reference_id)
  where entry_type = 'challenge_escrow_refund' and reference_id is not null;

-- Disable direct client-side challenge inserts. The SECURITY DEFINER RPC below
-- is the only authenticated member path for publishing funded challenges.
drop policy if exists "Members can publish active challenges" on public.challenges;
revoke insert on public.challenges from authenticated;

create or replace function public.buddy_create_funded_challenge(
  p_title text,
  p_description text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_reward_coins bigint
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_balance bigint;
  v_challenge uuid;
  v_title text := btrim(coalesce(p_title,''));
  v_description text := btrim(coalesce(p_description,''));
begin
  if v_user is null or not public.buddy_member_is_active() then
    raise exception 'Sign in with an active Buddy account to create a challenge' using errcode='42501';
  end if;
  if length(v_title) < 3 or length(v_title) > 120 then raise exception 'Challenge title must be between 3 and 120 characters'; end if;
  if length(v_description) < 10 or length(v_description) > 3500 then raise exception 'Challenge description must be between 10 and 3500 characters'; end if;
  if p_reward_coins is null or p_reward_coins < 0 then raise exception 'Prize pool must be zero or a positive whole number of Buddy Coins'; end if;
  if p_ends_at is null or p_ends_at <= now() then raise exception 'Set a future challenge closing date'; end if;
  if p_starts_at is not null and p_ends_at <= p_starts_at then raise exception 'Challenge closing date must be after its start date'; end if;

  -- Serialize concurrent spending by this member to prevent overspending.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text, 817263));
  select coalesce(sum(l.amount),0)::bigint into v_balance
    from public.buddy_coin_ledger l where l.user_id=v_user;
  if v_balance < p_reward_coins then
    raise exception 'Insufficient Buddy Coins. Available: %, required for escrow: %', v_balance, p_reward_coins
      using errcode='22003';
  end if;

  insert into public.challenges(created_by,title,description,starts_at,ends_at,
      reward_coins,proposed_reward_coins,status)
    values(v_user,v_title,v_description,p_starts_at,p_ends_at,
      p_reward_coins,p_reward_coins,'active')
    returning id into v_challenge;

  insert into public.challenge_reward_escrows(challenge_id,funded_by,amount,status)
    values(v_challenge,v_user,p_reward_coins,'funded');

  if p_reward_coins > 0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
      values(v_user,-p_reward_coins,'challenge_escrow_fund',v_challenge);
  end if;
  return v_challenge;
end $$;

revoke all on function public.buddy_create_funded_challenge(text,text,timestamptz,timestamptz,bigint) from public,anon;
grant execute on function public.buddy_create_funded_challenge(text,text,timestamptz,timestamptz,bigint) to authenticated;

-- Winner finalization consumes the escrow and credits the exact funded amount.
-- The existing popularity winner selection/tie-break rules are preserved.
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
    raise exception 'The seven-day voting period has not ended';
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

  select cs.id,cs.user_id,count(v.id)::bigint
    into v_submission,v_user,v_votes
  from public.challenge_submissions cs
  left join public.challenge_votes v on v.submission_id=cs.id and v.challenge_id=cs.challenge_id
  where cs.challenge_id=p_challenge_id and cs.review_status='approved'
    and cs.publish_consent=true and cs.visibility='public'
  group by cs.id,cs.user_id,cs.created_at
  order by count(v.id) desc,cs.created_at asc limit 1;
  if v_submission is null then raise exception 'There are no eligible public approved entries; use the owner refund workflow'; end if;

  insert into public.challenge_winners(challenge_id,submission_id,winner_id,vote_count,reward_coins,finalized_by)
    values(p_challenge_id,v_submission,v_user,coalesce(v_votes,0),v_reward,v_actor);
  if v_reward > 0 then
    insert into public.buddy_coin_ledger(user_id,amount,entry_type,reference_id)
      values(v_user,v_reward,'challenge_escrow_release',p_challenge_id);
  end if;
  update public.challenge_reward_escrows set status='released',settled_at=now(),
    settlement_reference=v_submission,settlement_note='Released to popularity-vote winner'
    where challenge_id=p_challenge_id;
  return v_submission;
end $$;

-- Owner-only refund for cancelled challenges with no entries, or completed
-- voting periods that produced no eligible public submissions.
create or replace function public.buddy_owner_refund_challenge_escrow(
  p_challenge_id uuid, p_reason text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := (select auth.uid());
  v_funder uuid;
  v_amount bigint;
  v_status text;
  v_ends timestamptz;
  v_submission_count bigint;
  v_challenge_status text;
begin
  if v_actor is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy owner may refund challenge escrow' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_reason,''))) < 8 then raise exception 'Provide a refund reason of at least eight characters'; end if;
  select e.funded_by,e.amount,e.status,c.ends_at,c.status
    into v_funder,v_amount,v_status,v_ends,v_challenge_status
    from public.challenge_reward_escrows e join public.challenges c on c.id=e.challenge_id
    where e.challenge_id=p_challenge_id for update of e,c;
  if not found then raise exception 'Challenge escrow not found'; end if;
  if v_status='refunded' then return; end if;
  if v_status <> 'funded' then raise exception 'Only funded escrow can be refunded'; end if;
  select count(*) into v_submission_count from public.challenge_submissions s where s.challenge_id=p_challenge_id;
  if v_submission_count > 0 and not (v_ends is not null and now() >= v_ends + interval '7 days') then
    raise exception 'Refund is allowed only before any entries exist, or after the voting period ends';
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

revoke all on function public.buddy_owner_finalize_challenge_winner(uuid) from public,anon;
grant execute on function public.buddy_owner_finalize_challenge_winner(uuid) to authenticated;
revoke all on function public.buddy_owner_refund_challenge_escrow(uuid,text) from public,anon;
grant execute on function public.buddy_owner_refund_challenge_escrow(uuid,text) to authenticated;

notify pgrst, 'reload schema';
commit;
