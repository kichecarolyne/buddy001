-- Buddy member enforcement and Owner/Admin member management.
-- Apply after database/admin-permissions.sql as the Supabase project owner.
-- Enforcement is append-only; this migration does not disable/delete Auth users.

begin;

do $$
begin
  if to_regclass('public.user_roles') is null
    or to_regclass('public.profiles') is null
    or to_regclass('public.admin_audit_log') is null then
    raise exception 'Apply admin-roles.sql and admin-permissions.sql before member-management.sql';
  end if;
end;
$$;

create table if not exists public.member_enforcement_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('suspend', 'restore', 'ban', 'unban')),
  reason text not null check (length(btrim(reason)) between 2 and 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists member_enforcement_history_latest_idx
  on public.member_enforcement_history (user_id, created_at desc, id desc);

alter table public.member_enforcement_history enable row level security;
revoke all on table public.member_enforcement_history from public, anon, authenticated;
grant select on table public.member_enforcement_history to authenticated;

drop policy if exists "Buddy admins read enforcement history" on public.member_enforcement_history;
create policy "Buddy admins read enforcement history"
  on public.member_enforcement_history for select to authenticated
  using (public.buddy_can_manage_members());
drop policy if exists "Buddy enforcement history privacy fence" on public.member_enforcement_history;
create policy "Buddy enforcement history privacy fence"
  on public.member_enforcement_history as restrictive for select to authenticated
  using (public.buddy_can_manage_members());

drop trigger if exists buddy_admin_audit_mutation on public.member_enforcement_history;
create trigger buddy_admin_audit_mutation
  after insert or update or delete on public.member_enforcement_history
  for each row execute function public.buddy_audit_admin_mutation();

create or replace function public.buddy_member_is_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select meh.action in ('restore', 'unban')
      or meh.action not in ('suspend', 'ban')
    from public.member_enforcement_history meh
    where meh.user_id = (select auth.uid())
    order by meh.created_at desc, meh.id desc
    limit 1
  ), true)
$$;

revoke all on function public.buddy_member_is_active() from public, anon;
grant execute on function public.buddy_member_is_active() to authenticated;

create or replace function public.buddy_my_admin_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select ur.role
  from public.user_roles ur
  where ur.user_id = (select auth.uid())
    and public.buddy_member_is_active()
$$;

create or replace function public.buddy_has_admin_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.buddy_member_is_active() and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role in ('owner', 'admin', 'moderator', 'reviewer')
  )
$$;

create or replace function public.buddy_is_owner_or_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.buddy_member_is_active() and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role in ('owner', 'admin')
  )
$$;

create or replace function public.buddy_is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.buddy_member_is_active() and exists (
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
  select public.buddy_member_is_active() and exists (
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
  select public.buddy_member_is_active() and exists (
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
  select public.buddy_member_is_active() and exists (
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
  select public.buddy_member_is_active() and exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role in ('owner', 'reviewer')
  )
$$;

revoke all on function public.buddy_my_admin_role() from public, anon;
revoke all on function public.buddy_has_admin_access() from public, anon;
revoke all on function public.buddy_is_owner_or_admin() from public, anon;
revoke all on function public.buddy_is_owner() from public;
revoke all on function public.buddy_can_manage_members() from public, anon;
revoke all on function public.buddy_can_manage_platform() from public, anon;
revoke all on function public.buddy_can_moderate_content() from public, anon;
revoke all on function public.buddy_can_review_submissions() from public;
grant execute on function public.buddy_my_admin_role() to authenticated;
grant execute on function public.buddy_has_admin_access() to authenticated;
grant execute on function public.buddy_is_owner_or_admin() to authenticated;
grant execute on function public.buddy_is_owner() to authenticated, anon;
grant execute on function public.buddy_can_manage_members() to authenticated;
grant execute on function public.buddy_can_manage_platform() to authenticated;
grant execute on function public.buddy_can_moderate_content() to authenticated;
grant execute on function public.buddy_can_review_submissions() to authenticated, anon;

create or replace function public.buddy_admin_search_managed_members(
  p_query text,
  p_limit integer default 25
)
returns table(
  user_id uuid,
  full_name text,
  username text,
  email text,
  bio text,
  avatar_url text,
  profile_url text,
  account_status text,
  enforcement_reason text,
  status_changed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
begin
  if (select auth.uid()) is null or not public.buddy_member_is_active()
    or not public.buddy_can_manage_members() then
    raise exception 'Only a Buddy admin or owner can search member accounts'
      using errcode = '42501';
  end if;
  if length(v_query) < 2 or length(v_query) > 100 then
    raise exception 'Member search must be between 2 and 100 characters'
      using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'Member search limit must be between 1 and 50'
      using errcode = '22023';
  end if;

  return query
  select
    u.id,
    coalesce(
      nullif(btrim(p.full_name), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(u.email, ''), '@', 1),
      'Buddy member'
    ),
    coalesce(nullif(btrim(p.username), ''), nullif(btrim(u.raw_user_meta_data ->> 'username'), '')),
    u.email::text,
    p.bio,
    p.avatar_url,
    p.id::text,
    case
      when latest.action = 'ban' then 'banned'
      when latest.action = 'suspend' then 'suspended'
      else 'active'
    end,
    latest.reason,
    latest.created_at
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join lateral (
    select meh.action, meh.reason, meh.created_at
    from public.member_enforcement_history meh
    where meh.user_id = u.id
    order by meh.created_at desc, meh.id desc
    limit 1
  ) latest on true
  where u.id::text = v_query
    or coalesce(u.email, '') ilike '%' || v_query || '%'
    or coalesce(p.full_name, '') ilike '%' || v_query || '%'
    or coalesce(p.username, '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'full_name', '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'name', '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'username', '') ilike '%' || v_query || '%'
  order by lower(coalesce(p.full_name, u.email, u.id::text))
  limit p_limit;
end;
$$;

create or replace function public.buddy_admin_member_enforcement_history(p_user_id uuid)
returns table(action text, reason text, created_by uuid, actor_name text, actor_email text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_member_is_active()
    or not public.buddy_can_manage_members() then
    raise exception 'Only a Buddy admin or owner can view member enforcement history'
      using errcode = '42501';
  end if;
  if p_user_id is null or not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'The registered member was not found'
      using errcode = 'P0002';
  end if;

  return query
  select
    meh.action,
    meh.reason,
    meh.created_by,
    coalesce(
      nullif(btrim(p.full_name), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(u.email, ''), '@', 1),
      meh.created_by::text
    ),
    u.email::text,
    meh.created_at
  from public.member_enforcement_history meh
  left join auth.users u on u.id = meh.created_by
  left join public.profiles p on p.id = meh.created_by
  where meh.user_id = p_user_id
  order by meh.created_at desc, meh.id desc
  limit 50;
end;
$$;

create or replace function public.buddy_admin_enforce_member(
  p_user_id uuid,
  p_action text,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
  v_current_status text := 'active';
begin
  if v_actor_id is null or not public.buddy_member_is_active()
    or not public.buddy_can_manage_members() then
    raise exception 'Only a Buddy admin or owner can enforce member account actions'
      using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id = v_actor_id or p_user_id = v_owner_id then
    raise exception 'The current staff account and configured Owner account are protected'
      using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('suspend', 'restore', 'ban', 'unban') then
    raise exception 'Choose suspend, restore, ban, or unban'
      using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 2 or length(p_reason) > 1000 then
    raise exception 'Provide an enforcement reason between 2 and 1000 characters'
      using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user_id) then
    raise exception 'The registered member was not found'
      using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.user_roles ur
    where ur.user_id = p_user_id and ur.role = 'owner'
  ) then
    raise exception 'The Buddy Owner account is protected'
      using errcode = '42501';
  end if;
  if p_action in ('ban', 'unban') and not public.buddy_is_owner() then
    raise exception 'Only the Buddy Owner can ban or unban accounts'
      using errcode = '42501';
  end if;

  select case
    when meh.action = 'ban' then 'banned'
    when meh.action = 'suspend' then 'suspended'
    else 'active'
  end
  into v_current_status
  from public.member_enforcement_history meh
  where meh.user_id = p_user_id
  order by meh.created_at desc, meh.id desc
  limit 1;
  v_current_status := coalesce(v_current_status, 'active');

  if p_action = 'suspend' and v_current_status <> 'active' then
    raise exception 'Only an active member can be suspended'
      using errcode = '55000';
  elsif p_action = 'restore' and v_current_status <> 'suspended' then
    raise exception 'Only a suspended member can be restored'
      using errcode = '55000';
  elsif p_action = 'ban' and v_current_status = 'banned' then
    raise exception 'This member is already banned'
      using errcode = '55000';
  elsif p_action = 'unban' and v_current_status <> 'banned' then
    raise exception 'Only a banned member can be unbanned'
      using errcode = '55000';
  end if;

  insert into public.member_enforcement_history(user_id, action, reason, created_by)
  values (p_user_id, p_action, btrim(p_reason), v_actor_id);
end;
$$;

revoke all on function public.buddy_admin_search_managed_members(text, integer) from public, anon;
revoke all on function public.buddy_admin_member_enforcement_history(uuid) from public, anon;
revoke all on function public.buddy_admin_enforce_member(uuid, text, text) from public, anon;
grant execute on function public.buddy_admin_search_managed_members(text, integer) to authenticated;
grant execute on function public.buddy_admin_member_enforcement_history(uuid) to authenticated;
grant execute on function public.buddy_admin_enforce_member(uuid, text, text) to authenticated;

-- Suspended/banned accounts retain read access but cannot create or mutate
-- content, relationships, community activity, or challenge participation.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'profiles', 'posts', 'post_comments', 'post_likes', 'post_reposts', 'post_saves',
    'discussions', 'discussion_comments', 'discussion_likes',
    'challenge_comments', 'challenge_participants', 'challenge_submissions',
    'community_members', 'community_polls', 'poll_options', 'poll_votes'
  ]
  loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format('drop policy if exists "Buddy active account insert fence" on public.%I', v_table);
      execute format('drop policy if exists "Buddy active account update fence" on public.%I', v_table);
      execute format('drop policy if exists "Buddy active account delete fence" on public.%I', v_table);
      execute format(
        'create policy "Buddy active account insert fence" on public.%I as restrictive for insert to authenticated with check (public.buddy_member_is_active())',
        v_table
      );
      execute format(
        'create policy "Buddy active account update fence" on public.%I as restrictive for update to authenticated using (public.buddy_member_is_active()) with check (public.buddy_member_is_active())',
        v_table
      );
      execute format(
        'create policy "Buddy active account delete fence" on public.%I as restrictive for delete to authenticated using (public.buddy_member_is_active())',
        v_table
      );
    end if;
  end loop;
end;
$$;

do $$
begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists "Buddy active account media upload fence" on storage.objects;
    create policy "Buddy active account media upload fence"
      on storage.objects as restrictive for insert to authenticated
      with check (
        bucket_id not in ('buddy-media', 'buddy-profiles', 'buddy-challenge-submissions')
        or public.buddy_member_is_active()
      );
    drop policy if exists "Buddy active account media update fence" on storage.objects;
    create policy "Buddy active account media update fence"
      on storage.objects as restrictive for update to authenticated
      using (
        bucket_id not in ('buddy-media', 'buddy-profiles', 'buddy-challenge-submissions')
        or public.buddy_member_is_active()
      )
      with check (
        bucket_id not in ('buddy-media', 'buddy-profiles', 'buddy-challenge-submissions')
        or public.buddy_member_is_active()
      );
    drop policy if exists "Buddy active account media delete fence" on storage.objects;
    create policy "Buddy active account media delete fence"
      on storage.objects as restrictive for delete to authenticated
      using (
        bucket_id not in ('buddy-media', 'buddy-profiles', 'buddy-challenge-submissions')
        or public.buddy_member_is_active()
        or public.buddy_can_moderate_content()
      );
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
