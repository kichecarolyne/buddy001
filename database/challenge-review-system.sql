-- Buddy reviewer workflow enhancements.
-- Apply after admin-permissions.sql and member-management.sql.
-- Reviews and flags are append-only and do not replace the existing submission flow.

begin;

do $$
begin
  if to_regclass('public.challenge_submissions') is null
    or to_regclass('public.challenges') is null
    or to_regclass('public.user_roles') is null
    or to_regclass('public.admin_audit_log') is null
    or to_regclass('public.member_enforcement_history') is null then
    raise exception 'Apply challenge, admin-permissions, and member-management migrations before challenge-review-system.sql';
  end if;
end;
$$;

create table if not exists public.challenge_submission_review_history (
  id bigint generated always as identity primary key,
  submission_id uuid not null,
  reviewer_id uuid not null,
  decision text not null check (decision in ('approved', 'rejected', 'resubmission_requested')),
  reason text not null,
  created_at timestamptz not null default now(),
  constraint challenge_submission_review_history_once unique (submission_id)
);

create table if not exists public.challenge_submission_flags (
  id bigint generated always as identity primary key,
  submission_id uuid not null,
  reviewer_id uuid not null,
  reason text not null check (length(btrim(reason)) between 2 and 1000),
  created_at timestamptz not null default now(),
  constraint challenge_submission_flags_once_per_reviewer unique (submission_id, reviewer_id)
);

create index if not exists challenge_submission_review_history_created_idx
  on public.challenge_submission_review_history (created_at desc);
create index if not exists challenge_submission_flags_created_idx
  on public.challenge_submission_flags (created_at desc);

alter table public.challenge_submission_review_history enable row level security;
alter table public.challenge_submission_flags enable row level security;
revoke all on table public.challenge_submission_review_history from public, anon, authenticated;
revoke all on table public.challenge_submission_flags from public, anon, authenticated;
grant select on table public.challenge_submission_review_history to authenticated;
grant select on table public.challenge_submission_flags to authenticated;

drop policy if exists "Buddy reviewers read review history" on public.challenge_submission_review_history;
create policy "Buddy reviewers read review history"
  on public.challenge_submission_review_history for select to authenticated
  using (public.buddy_can_review_submissions());
drop policy if exists "Buddy review history privacy fence" on public.challenge_submission_review_history;
create policy "Buddy review history privacy fence"
  on public.challenge_submission_review_history as restrictive for select to authenticated
  using (public.buddy_can_review_submissions());

drop policy if exists "Buddy reviewers read submission flags" on public.challenge_submission_flags;
create policy "Buddy reviewers read submission flags"
  on public.challenge_submission_flags for select to authenticated
  using (public.buddy_can_review_submissions());
drop policy if exists "Buddy submission flag privacy fence" on public.challenge_submission_flags;
create policy "Buddy submission flag privacy fence"
  on public.challenge_submission_flags as restrictive for select to authenticated
  using (public.buddy_can_review_submissions());

drop trigger if exists buddy_admin_audit_mutation on public.challenge_submission_review_history;
create trigger buddy_admin_audit_mutation
  after insert or update or delete on public.challenge_submission_review_history
  for each row execute function public.buddy_audit_admin_mutation();
drop trigger if exists buddy_admin_audit_mutation on public.challenge_submission_flags;
create trigger buddy_admin_audit_mutation
  after insert or update or delete on public.challenge_submission_flags
  for each row execute function public.buddy_audit_admin_mutation();

create or replace function public.buddy_review_pending_submissions(p_limit integer default 50)
returns table(
  submission_id uuid,
  challenge_id uuid,
  challenge_title text,
  challenge_requirements text,
  submitter_id uuid,
  caption text,
  storage_path text,
  created_at timestamptz,
  flagged_suspicious boolean,
  flagged_by_me boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_member_is_active()
    or not public.buddy_can_review_submissions() then
    raise exception 'Only an active Buddy reviewer or owner may view the review queue'
      using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Review queue limit must be between 1 and 100'
      using errcode = '22023';
  end if;

  return query
  select cs.id, cs.challenge_id, c.title, coalesce(c.description, ''),
         cs.user_id, cs.caption, cs.storage_path, cs.created_at,
         exists (
           select 1 from public.challenge_submission_flags f
           where f.submission_id = cs.id
         ),
         exists (
           select 1 from public.challenge_submission_flags f
           where f.submission_id = cs.id and f.reviewer_id = (select auth.uid())
         )
  from public.challenge_submissions cs
  join public.challenges c on c.id = cs.challenge_id
  where cs.review_status = 'pending'
  order by cs.created_at
  limit p_limit;
end;
$$;

create or replace function public.buddy_review_challenge_submission(
  p_submission_id uuid,
  p_decision text,
  p_feedback text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_submitter_id uuid;
  v_status text;
  v_reason text := nullif(btrim(p_feedback), '');
begin
  if v_actor_id is null or not public.buddy_member_is_active()
    or not public.buddy_can_review_submissions() then
    raise exception 'Only an active Buddy reviewer or owner may review submissions'
      using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected', 'resubmission_requested') then
    raise exception 'Choose approved, rejected, or resubmission_requested'
      using errcode = '22023';
  end if;
  if v_reason is not null and length(v_reason) > 2000 then
    raise exception 'Review feedback cannot exceed 2000 characters'
      using errcode = '22023';
  end if;
  if p_decision <> 'approved' and (v_reason is null or length(v_reason) < 2) then
    raise exception 'Provide feedback when rejecting or requesting a resubmission'
      using errcode = '22023';
  end if;

  select cs.user_id, cs.review_status
  into v_submitter_id, v_status
  from public.challenge_submissions cs
  where cs.id = p_submission_id
  for update;

  if not found then
    raise exception 'Challenge submission was not found'
      using errcode = 'P0002';
  end if;
  if v_submitter_id = v_actor_id then
    raise exception 'You cannot review your own challenge submission'
      using errcode = '42501';
  end if;
  if v_status <> 'pending' then
    raise exception 'Only pending submissions can be reviewed'
      using errcode = '55000';
  end if;

  update public.challenge_submissions
  set review_status = p_decision,
      reviewed_by = v_actor_id,
      reviewed_at = now(),
      review_feedback = v_reason
  where id = p_submission_id;

  insert into public.challenge_submission_review_history(
    submission_id, reviewer_id, decision, reason
  ) values (
    p_submission_id, v_actor_id, p_decision,
    coalesce(v_reason, 'Approved; no additional feedback provided.')
  );
end;
$$;

create or replace function public.buddy_flag_challenge_submission(
  p_submission_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_submitter_id uuid;
  v_status text;
begin
  if v_actor_id is null or not public.buddy_member_is_active()
    or not public.buddy_can_review_submissions() then
    raise exception 'Only an active Buddy reviewer or owner may flag submissions'
      using errcode = '42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 2 or length(p_reason) > 1000 then
    raise exception 'Provide a suspicious-submission reason between 2 and 1000 characters'
      using errcode = '22023';
  end if;

  select cs.user_id, cs.review_status
  into v_submitter_id, v_status
  from public.challenge_submissions cs
  where cs.id = p_submission_id
  for update;
  if not found then
    raise exception 'Challenge submission was not found'
      using errcode = 'P0002';
  end if;
  if v_submitter_id = v_actor_id then
    raise exception 'You cannot flag your own challenge submission'
      using errcode = '42501';
  end if;
  if v_status <> 'pending' then
    raise exception 'Only pending submissions can be flagged'
      using errcode = '55000';
  end if;

  insert into public.challenge_submission_flags(submission_id, reviewer_id, reason)
  values (p_submission_id, v_actor_id, btrim(p_reason))
  on conflict (submission_id, reviewer_id) do nothing;

  if not found then
    raise exception 'You have already flagged this submission'
      using errcode = '23505';
  end if;
end;
$$;

create or replace function public.buddy_review_submission_history(p_limit integer default 50)
returns table(
  event_type text,
  submission_id uuid,
  challenge_title text,
  reviewer_id uuid,
  decision text,
  reason text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_member_is_active()
    or not public.buddy_can_review_submissions() then
    raise exception 'Only an active Buddy reviewer or owner may view review history'
      using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Review history limit must be between 1 and 100'
      using errcode = '22023';
  end if;

  return query
  select h.event_type, h.submission_id, coalesce(c.title, 'Challenge submission'),
         h.reviewer_id, h.decision, h.reason, h.created_at
  from (
    select 'decision'::text as event_type, rh.submission_id, rh.reviewer_id,
           rh.decision, rh.reason, rh.created_at
    from public.challenge_submission_review_history rh
    union all
    select 'suspicious flag'::text, f.submission_id, f.reviewer_id,
           'flagged_suspicious'::text, f.reason, f.created_at
    from public.challenge_submission_flags f
  ) h
  left join public.challenge_submissions cs on cs.id = h.submission_id
  left join public.challenges c on c.id = cs.challenge_id
  order by h.created_at desc
  limit p_limit;
end;
$$;

revoke all on function public.buddy_review_pending_submissions(integer) from public, anon;
revoke all on function public.buddy_review_challenge_submission(uuid, text, text) from public, anon;
revoke all on function public.buddy_flag_challenge_submission(uuid, text) from public, anon;
revoke all on function public.buddy_review_submission_history(integer) from public, anon;
grant execute on function public.buddy_review_pending_submissions(integer) to authenticated;
grant execute on function public.buddy_review_challenge_submission(uuid, text, text) to authenticated;
grant execute on function public.buddy_flag_challenge_submission(uuid, text) to authenticated;
grant execute on function public.buddy_review_submission_history(integer) to authenticated;

notify pgrst, 'reload schema';
commit;
