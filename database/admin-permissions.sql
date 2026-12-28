-- Buddy granular administration permissions.
-- Apply after schema.sql, policies.sql, member_profiles.sql, phase2.sql,
-- comment-management.sql, challenge-submission-storage.sql,
-- admin-roles.sql, and admin-dashboard-functions.sql.
-- Run as the Supabase project owner. This migration is additive and does not
-- delete application data or replace existing tables.

begin;

do $$
begin
  if to_regclass('public.user_roles') is null
    or to_regclass('public.profiles') is null
    or to_regclass('public.communities') is null
    or to_regclass('public.community_members') is null
    or to_regclass('public.discussions') is null
    or to_regclass('public.discussion_comments') is null
    or to_regclass('public.challenge_comments') is null
    or to_regclass('public.challenges') is null
    or to_regclass('public.challenge_participants') is null
    or to_regclass('public.challenge_submissions') is null
    or to_regclass('public.buddy_coin_ledger') is null
    or to_regclass('public.posts') is null
    or to_regclass('public.post_comments') is null then
      raise exception 'Apply Buddy schema, profile, comment, and admin-role migrations before admin-permissions.sql';
    end if;
end;
$$;

-- Bootstrap the configured platform owner, but fail safely if a different
-- owner already exists instead of silently transferring ownership.
do $$
declare
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
begin
  if not exists (select 1 from auth.users u where u.id = v_owner_id) then
    raise exception 'Configured Buddy owner UUID was not found in auth.users';
  end if;

  if exists (
    select 1
    from public.user_roles ur
    where ur.role = 'owner' and ur.user_id <> v_owner_id
  ) then
    raise exception 'A different Buddy owner already exists; resolve owner rows before applying this migration';
  end if;

  insert into public.user_roles (user_id, role)
  values (v_owner_id, 'owner')
  on conflict (user_id) do update set role = excluded.role;
end;
$$;

create unique index if not exists buddy_user_roles_single_owner_idx
  on public.user_roles (role)
  where role = 'owner';

create or replace function public.buddy_is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role = 'owner'
  )
$$;

create or replace function public.buddy_can_manage_members()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role in ('owner', 'admin')
  )
$$;

create or replace function public.buddy_can_manage_platform()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role in ('owner', 'admin')
  )
$$;

create or replace function public.buddy_can_moderate_content()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role in ('owner', 'admin', 'moderator')
  )
$$;

create or replace function public.buddy_can_review_submissions()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role in ('owner', 'reviewer')
  )
$$;

revoke all on function public.buddy_is_owner() from public, anon;
revoke all on function public.buddy_can_manage_members() from public, anon;
revoke all on function public.buddy_can_manage_platform() from public, anon;
revoke all on function public.buddy_can_moderate_content() from public, anon;
revoke all on function public.buddy_can_review_submissions() from public, anon;
grant execute on function public.buddy_is_owner() to authenticated;
grant execute on function public.buddy_can_manage_members() to authenticated;
grant execute on function public.buddy_can_manage_platform() to authenticated;
grant execute on function public.buddy_can_moderate_content() to authenticated;
grant execute on function public.buddy_can_review_submissions() to authenticated;
grant execute on function public.buddy_is_owner() to anon;
grant execute on function public.buddy_can_review_submissions() to anon;

-- Direct role-table writes remain disabled; role changes use the existing
-- owner-checked RPCs in admin-dashboard-functions.sql.
alter table public.user_roles enable row level security;
revoke all on table public.user_roles from public, anon, authenticated;
grant select on table public.user_roles to authenticated;
drop policy if exists "Users can read own role" on public.user_roles;
create policy "Users can read own role"
  on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "Buddy role rows are private" on public.user_roles;
create policy "Buddy role rows are private"
  on public.user_roles as restrictive for select to authenticated
  using (user_id = (select auth.uid()));

-- Audit records contain identifiers and action types only, not content or
-- private submission data. Only the owner can read them; triggers write them.
create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  target_table text not null,
  target_id text,
  metadata jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_audit_log add column if not exists metadata jsonb;
alter table public.admin_audit_log enable row level security;
revoke all on table public.admin_audit_log from public, anon, authenticated;
grant select on table public.admin_audit_log to authenticated;
drop policy if exists "Buddy owner reads admin audit log" on public.admin_audit_log;
create policy "Buddy owner reads admin audit log"
  on public.admin_audit_log for select to authenticated
  using (public.buddy_is_owner());

create or replace function public.buddy_audit_admin_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_row jsonb;
  v_old_row jsonb;
  v_target_id text;
  v_metadata jsonb;
begin
  if v_actor_id is null or not public.buddy_has_admin_access() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
  end if;
  if tg_op = 'UPDATE' or tg_op = 'DELETE' then
    v_old_row := to_jsonb(old);
  end if;

  v_target_id := coalesce(
    v_row ->> 'id',
    v_row ->> 'user_id',
    v_row ->> 'challenge_id',
    v_row ->> 'post_id',
    v_row ->> 'discussion_id',
    v_row ->> 'community_id'
  );
  if tg_table_name = 'user_roles' then
    v_metadata := jsonb_build_object(
      'role_before', v_old_row ->> 'role',
      'role_after', v_row ->> 'role'
    );
  end if;

  insert into public.admin_audit_log (actor_id, action, target_table, target_id, metadata)
  values (v_actor_id, tg_op, tg_table_name, v_target_id, v_metadata);

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function public.buddy_audit_admin_mutation() from public, anon, authenticated;

-- Reviewers and the owner may inspect private submissions. Members retain
-- access to their own records and the existing public-consent behavior.
alter table public.challenge_submissions enable row level security;
revoke all on table public.challenge_submissions from public, anon, authenticated;
grant select on table public.challenge_submissions to anon, authenticated;
grant insert (
  challenge_id, user_id, storage_path, caption,
  review_status, publish_consent, visibility
) on table public.challenge_submissions to authenticated;

alter table public.challenge_submissions
  add column if not exists reviewed_by uuid references auth.users(id) on delete set null,
  add column if not exists reviewed_at timestamptz,
  add column if not exists review_feedback text;

do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.challenge_submissions'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%review_status%'
  loop
    execute format(
      'alter table public.challenge_submissions drop constraint %I',
      v_constraint.conname
    );
  end loop;
end;
$$;

alter table public.challenge_submissions
  add constraint buddy_challenge_submission_review_status_check
  check (review_status in ('pending', 'approved', 'rejected', 'resubmission_requested'));

drop policy if exists "Buddy can read permitted submissions" on public.challenge_submissions;
create policy "Buddy can read permitted submissions"
  on public.challenge_submissions for select to anon, authenticated
  using (
    user_id = (select auth.uid())
    or public.buddy_can_review_submissions()
    or (
      review_status = 'approved'
      and publish_consent = true
      and visibility = 'public'
    )
  );

drop policy if exists "Buddy submission privacy fence" on public.challenge_submissions;
create policy "Buddy submission privacy fence"
  on public.challenge_submissions as restrictive for select to anon, authenticated
  using (
    (
      (select auth.uid()) is not null
      and (
        user_id = (select auth.uid())
        or public.buddy_can_review_submissions()
      )
    )
    or (
      review_status = 'approved'
      and publish_consent = true
      and visibility = 'public'
    )
  );

drop policy if exists "Buddy members submit pending private entries" on public.challenge_submissions;
create policy "Buddy members submit pending private entries"
  on public.challenge_submissions for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and review_status = 'pending'
    and publish_consent = false
    and visibility = 'private'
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

drop policy if exists "Buddy submission insert fence" on public.challenge_submissions;
create policy "Buddy submission insert fence"
  on public.challenge_submissions as restrictive for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and review_status = 'pending'
    and publish_consent = false
    and visibility = 'private'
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
begin
  if v_actor_id is null or not public.buddy_can_review_submissions() then
    raise exception 'Only a Buddy reviewer or owner may review submissions'
      using errcode = '42501';
  end if;
  if p_decision not in ('approved', 'rejected', 'resubmission_requested') then
    raise exception 'Choose approved, rejected, or resubmission_requested'
      using errcode = '22023';
  end if;
  if p_feedback is not null and length(p_feedback) > 2000 then
    raise exception 'Review feedback cannot exceed 2000 characters'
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
      review_feedback = nullif(btrim(p_feedback), '')
  where id = p_submission_id;
end;
$$;

revoke all on function public.buddy_review_challenge_submission(uuid, text, text) from public, anon;
grant execute on function public.buddy_review_challenge_submission(uuid, text, text) to authenticated;

-- The private bucket remains uploader-only for writes/deletes. Reviewers can
-- read only files referenced by a submission; the owner can inspect the bucket.
drop policy if exists "Buddy reviewers read linked submission media" on storage.objects;
create policy "Buddy reviewers read linked submission media"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'buddy-challenge-submissions'
    and public.buddy_can_review_submissions()
    and exists (
      select 1
      from public.challenge_submissions cs
      where cs.storage_path = storage.objects.name
    )
  );

drop policy if exists "Buddy private submission media read fence" on storage.objects;
create policy "Buddy private submission media read fence"
  on storage.objects as restrictive for select to anon, authenticated
  using (
    bucket_id <> 'buddy-challenge-submissions'
    or (
      (select auth.uid()) is not null
      and (
        (storage.foldername(name))[1] = (select auth.uid())::text
        or public.buddy_is_owner()
        or (
          public.buddy_can_review_submissions()
          and exists (
            select 1
            from public.challenge_submissions cs
            where cs.storage_path = storage.objects.name
          )
        )
      )
    )
  );

drop policy if exists "Buddy private submission media insert fence" on storage.objects;
create policy "Buddy private submission media insert fence"
  on storage.objects as restrictive for insert to authenticated
  with check (
    bucket_id <> 'buddy-challenge-submissions'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Buddy private submission media delete fence" on storage.objects;
create policy "Buddy private submission media delete fence"
  on storage.objects as restrictive for delete to authenticated
  using (
    bucket_id <> 'buddy-challenge-submissions'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Buddy private submission media update fence" on storage.objects;
create policy "Buddy private submission media update fence"
  on storage.objects as restrictive for update to authenticated
  using (
    bucket_id <> 'buddy-challenge-submissions'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id <> 'buddy-challenge-submissions'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Wallet data is private to its member and the platform owner. Browser writes
-- are disabled; challenge rewards are credited through an owner-only RPC.
alter table public.buddy_coin_ledger enable row level security;
revoke all on table public.buddy_coin_ledger from public, anon, authenticated;
grant select on table public.buddy_coin_ledger to authenticated;

drop policy if exists "Buddy members read own wallet entries" on public.buddy_coin_ledger;
create policy "Buddy members read own wallet entries"
  on public.buddy_coin_ledger for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "Buddy owner reads all wallet entries" on public.buddy_coin_ledger;
create policy "Buddy owner reads all wallet entries"
  on public.buddy_coin_ledger for select to authenticated
  using (public.buddy_is_owner());
drop policy if exists "Buddy wallet privacy fence" on public.buddy_coin_ledger;
create policy "Buddy wallet privacy fence"
  on public.buddy_coin_ledger as restrictive for select to authenticated
  using (
    user_id = (select auth.uid())
    or public.buddy_is_owner()
  );

do $$
begin
  if exists (
    select 1
    from public.buddy_coin_ledger l
    where l.entry_type = 'challenge_reward'
      and l.reference_id is not null
    group by l.reference_id
    having count(*) > 1
  ) then
    raise exception 'Duplicate challenge_reward ledger entries exist; reconcile them before applying the unique payout index';
  end if;
end;
$$;

create unique index if not exists buddy_coin_ledger_one_challenge_reward_idx
  on public.buddy_coin_ledger (reference_id)
  where entry_type = 'challenge_reward' and reference_id is not null;

create or replace function public.buddy_owner_award_challenge_reward(p_submission_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_user_id uuid;
  v_status text;
  v_reward bigint;
  v_ledger_id uuid;
begin
  if v_actor_id is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy owner may award challenge rewards'
      using errcode = '42501';
  end if;

  select cs.user_id, cs.review_status, c.reward_coins
  into v_user_id, v_status, v_reward
  from public.challenge_submissions cs
  join public.challenges c on c.id = cs.challenge_id
  where cs.id = p_submission_id
  for update of cs;

  if not found then
    raise exception 'Challenge submission was not found'
      using errcode = 'P0002';
  end if;
  if v_status <> 'approved' then
    raise exception 'Only approved challenge submissions may receive rewards'
      using errcode = '55000';
  end if;
  if v_reward <= 0 then
    raise exception 'This challenge has no reward to award'
      using errcode = '22023';
  end if;

  insert into public.buddy_coin_ledger (user_id, amount, entry_type, reference_id)
  values (v_user_id, v_reward, 'challenge_reward', p_submission_id)
  on conflict (reference_id)
    where entry_type = 'challenge_reward' and reference_id is not null
  do nothing
  returning id into v_ledger_id;

  if v_ledger_id is null then
    select l.id into v_ledger_id
    from public.buddy_coin_ledger l
    where l.entry_type = 'challenge_reward'
      and l.reference_id = p_submission_id;
  end if;

  return v_ledger_id;
end;
$$;

revoke all on function public.buddy_owner_award_challenge_reward(uuid) from public, anon;
grant execute on function public.buddy_owner_award_challenge_reward(uuid) to authenticated;

-- Explicit column grants prevent staff from changing row ownership or
-- moderation metadata while preserving existing member edit flows.
do $$
declare
  v_table text;
  v_columns text;
begin
  foreach v_table in array array[
    'posts',
    'post_comments',
    'discussion_comments',
    'challenge_comments',
    'discussions',
    'communities',
    'challenges'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      select string_agg(format('%I', c.column_name), ', ')
      into v_columns
      from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = v_table;

      execute format(
        'revoke update on table public.%I from public, anon, authenticated',
        v_table
      );
      if v_columns is not null then
        execute format(
          'revoke update (%s) on table public.%I from public, anon, authenticated',
          v_columns, v_table
        );
      end if;
    end if;
  end loop;
end;
$$;

-- Restore only the columns used by existing member edit forms.
grant update (content, media_url, media_type, updated_at) on public.posts to authenticated;
grant update (body) on public.post_comments to authenticated;
grant update (body) on public.discussion_comments to authenticated;
grant update (body) on public.challenge_comments to authenticated;
grant update (community_id, title, body, updated_at) on public.discussions to authenticated;
grant update (name, description, privacy) on public.communities to authenticated;
grant update (title, description, starts_at, ends_at, proposed_reward_coins)
  on public.challenges to authenticated;
grant select on public.profiles, public.communities, public.community_members,
  public.discussions, public.discussion_comments, public.challenge_comments,
  public.challenges, public.challenge_participants to authenticated;

revoke delete on table public.posts, public.post_comments, public.discussion_comments,
  public.challenge_comments, public.discussions
  from public, anon, authenticated;
grant delete on table public.posts, public.post_comments, public.discussion_comments,
  public.challenge_comments, public.discussions to authenticated;

-- Admins can inspect member profiles and manage platform records. Moderators
-- can update/remove content without gaining access to rewards or staff data.
drop policy if exists "Buddy admins read member profiles" on public.profiles;
create policy "Buddy admins read member profiles"
  on public.profiles for select to authenticated
  using (public.buddy_can_manage_members());

drop policy if exists "Buddy admins read all communities" on public.communities;
drop policy if exists "Buddy staff read all communities" on public.communities;
create policy "Buddy staff read all communities"
  on public.communities for select to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy admins update communities" on public.communities;
create policy "Buddy admins update communities"
  on public.communities for update to authenticated
  using (public.buddy_can_manage_platform())
  with check (public.buddy_can_manage_platform());
drop policy if exists "Buddy admins read community rosters" on public.community_members;
create policy "Buddy admins read community rosters"
  on public.community_members for select to authenticated
  using (public.buddy_can_manage_platform());

drop policy if exists "Buddy admins read all challenges" on public.challenges;
create policy "Buddy admins read all challenges"
  on public.challenges for select to authenticated
  using (public.buddy_can_manage_platform());
drop policy if exists "Buddy admins update challenges" on public.challenges;
create policy "Buddy admins update challenges"
  on public.challenges for update to authenticated
  using (public.buddy_can_manage_platform())
  with check (public.buddy_can_manage_platform());

create or replace function public.buddy_admin_set_challenge_status(
  p_challenge_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_can_manage_platform() then
    raise exception 'Only a Buddy admin or owner may manage challenge status'
      using errcode = '42501';
  end if;
  if p_status not in ('draft', 'active', 'closed') then
    raise exception 'Choose draft, active, or closed'
      using errcode = '22023';
  end if;

  update public.challenges
  set status = p_status
  where id = p_challenge_id;

  if not found then
    raise exception 'Challenge was not found'
      using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.buddy_admin_set_challenge_status(uuid, text) from public, anon;
grant execute on function public.buddy_admin_set_challenge_status(uuid, text) to authenticated;

create or replace function public.buddy_reviewer_pending_submissions(p_limit integer default 50)
returns table(
  submission_id uuid,
  challenge_id uuid,
  challenge_title text,
  submitter_id uuid,
  caption text,
  storage_path text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_can_review_submissions() then
    raise exception 'Only a Buddy reviewer or owner may view the review queue'
      using errcode = '42501';
  end if;
  if p_limit < 1 or p_limit > 100 then
    raise exception 'Review queue limit must be between 1 and 100'
      using errcode = '22023';
  end if;

  return query
  select cs.id, cs.challenge_id, c.title, cs.user_id, cs.caption,
         cs.storage_path, cs.created_at
  from public.challenge_submissions cs
  join public.challenges c on c.id = cs.challenge_id
  where cs.review_status = 'pending'
  order by cs.created_at
  limit p_limit;
end;
$$;

revoke all on function public.buddy_reviewer_pending_submissions(integer) from public, anon;
grant execute on function public.buddy_reviewer_pending_submissions(integer) to authenticated;

-- Moderation policies cover feed posts, comments, and community discussions.
alter table public.posts enable row level security;
alter table public.post_comments enable row level security;
alter table public.discussion_comments enable row level security;
alter table public.challenge_comments enable row level security;
alter table public.discussions enable row level security;
alter table public.communities enable row level security;
alter table public.challenges enable row level security;
alter table public.profiles enable row level security;
alter table public.community_members enable row level security;

drop policy if exists "Buddy members update own posts" on public.posts;
create policy "Buddy members update own posts"
  on public.posts for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists "Buddy staff update posts" on public.posts;
create policy "Buddy staff update posts"
  on public.posts for update to authenticated
  using (public.buddy_can_moderate_content())
  with check (public.buddy_can_moderate_content());
drop policy if exists "Buddy posts update fence" on public.posts;
create policy "Buddy posts update fence"
  on public.posts as restrictive for update to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content())
  with check (user_id = (select auth.uid()) or public.buddy_can_moderate_content());
drop policy if exists "Buddy members delete own posts" on public.posts;
create policy "Buddy members delete own posts"
  on public.posts for delete to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "Buddy staff delete posts" on public.posts;
create policy "Buddy staff delete posts"
  on public.posts for delete to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy posts delete fence" on public.posts;
create policy "Buddy posts delete fence"
  on public.posts as restrictive for delete to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content());

drop policy if exists "Buddy staff update post comments" on public.post_comments;
create policy "Buddy staff update post comments"
  on public.post_comments for update to authenticated
  using (public.buddy_can_moderate_content())
  with check (public.buddy_can_moderate_content());
drop policy if exists "Buddy post comment update fence" on public.post_comments;
create policy "Buddy post comment update fence"
  on public.post_comments as restrictive for update to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content())
  with check (user_id = (select auth.uid()) or public.buddy_can_moderate_content());
drop policy if exists "Buddy staff delete post comments" on public.post_comments;
create policy "Buddy staff delete post comments"
  on public.post_comments for delete to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy post comment delete fence" on public.post_comments;
create policy "Buddy post comment delete fence"
  on public.post_comments as restrictive for delete to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content());

drop policy if exists "Buddy staff update discussion comments" on public.discussion_comments;
create policy "Buddy staff update discussion comments"
  on public.discussion_comments for update to authenticated
  using (public.buddy_can_moderate_content())
  with check (public.buddy_can_moderate_content());
drop policy if exists "Buddy discussion comment update fence" on public.discussion_comments;
create policy "Buddy discussion comment update fence"
  on public.discussion_comments as restrictive for update to authenticated
  using (author_id = (select auth.uid()) or public.buddy_can_moderate_content())
  with check (author_id = (select auth.uid()) or public.buddy_can_moderate_content());
drop policy if exists "Buddy staff delete discussion comments" on public.discussion_comments;
create policy "Buddy staff delete discussion comments"
  on public.discussion_comments for delete to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy discussion comment delete fence" on public.discussion_comments;
create policy "Buddy discussion comment delete fence"
  on public.discussion_comments as restrictive for delete to authenticated
  using (author_id = (select auth.uid()) or public.buddy_can_moderate_content());

drop policy if exists "Buddy staff update challenge comments" on public.challenge_comments;
create policy "Buddy staff update challenge comments"
  on public.challenge_comments for update to authenticated
  using (public.buddy_can_moderate_content())
  with check (public.buddy_can_moderate_content());
drop policy if exists "Buddy challenge comment update fence" on public.challenge_comments;
create policy "Buddy challenge comment update fence"
  on public.challenge_comments as restrictive for update to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content())
  with check (user_id = (select auth.uid()) or public.buddy_can_moderate_content());
drop policy if exists "Buddy staff delete challenge comments" on public.challenge_comments;
create policy "Buddy staff delete challenge comments"
  on public.challenge_comments for delete to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy challenge comment delete fence" on public.challenge_comments;
create policy "Buddy challenge comment delete fence"
  on public.challenge_comments as restrictive for delete to authenticated
  using (user_id = (select auth.uid()) or public.buddy_can_moderate_content());

drop policy if exists "Buddy staff update discussions" on public.discussions;
create policy "Buddy staff update discussions"
  on public.discussions for update to authenticated
  using (public.buddy_can_moderate_content())
  with check (public.buddy_can_moderate_content());
drop policy if exists "Buddy discussions update fence" on public.discussions;
create policy "Buddy discussions update fence"
  on public.discussions as restrictive for update to authenticated
  using (author_id = (select auth.uid()) or public.buddy_can_moderate_content())
  with check (author_id = (select auth.uid()) or public.buddy_can_moderate_content());
drop policy if exists "Buddy staff delete discussions" on public.discussions;
create policy "Buddy staff delete discussions"
  on public.discussions for delete to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy discussions delete fence" on public.discussions;
create policy "Buddy discussions delete fence"
  on public.discussions as restrictive for delete to authenticated
  using (author_id = (select auth.uid()) or public.buddy_can_moderate_content());

-- Existing member updates and staff updates share narrow, immutable ownership
-- columns; the restrictive policies prevent older permissive policies from
-- widening these operations.
drop policy if exists "Buddy community update fence" on public.communities;
create policy "Buddy community update fence"
  on public.communities as restrictive for update to authenticated
  using (owner_id = (select auth.uid()) or public.buddy_can_manage_platform())
  with check (owner_id = (select auth.uid()) or public.buddy_can_manage_platform());
drop policy if exists "Buddy challenge update fence" on public.challenges;
create policy "Buddy challenge update fence"
  on public.challenges as restrictive for update to authenticated
  using (created_by = (select auth.uid()) or public.buddy_can_manage_platform())
  with check (created_by = (select auth.uid()) or public.buddy_can_manage_platform());

drop policy if exists "Buddy staff read discussions" on public.discussions;
create policy "Buddy staff read discussions"
  on public.discussions for select to authenticated
  using (public.buddy_can_moderate_content());

-- Record administrative mutations without retaining the affected row contents.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'user_roles',
    'profiles',
    'posts',
    'post_comments',
    'discussion_comments',
    'challenge_comments',
    'discussions',
    'communities',
    'challenges',
    'challenge_submissions',
    'buddy_coin_ledger'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format(
        'drop trigger if exists buddy_admin_audit_mutation on public.%I',
        v_table
      );
      execute format(
        'create trigger buddy_admin_audit_mutation after insert or update or delete on public.%I for each row execute function public.buddy_audit_admin_mutation()',
        v_table
      );
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
