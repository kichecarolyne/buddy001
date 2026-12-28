-- Buddy owner-only staff management.
-- Apply after admin-dashboard-functions.sql and admin-permissions.sql.
-- Run as the Supabase project owner. No application data is removed.

begin;

do $$
begin
  if to_regclass('public.user_roles') is null
    or to_regclass('public.profiles') is null
    or to_regclass('public.admin_audit_log') is null then
    raise exception 'Apply admin-roles.sql and admin-permissions.sql before admin-staff-management.sql';
  end if;
  if not exists (
    select 1
    from pg_trigger t
    where t.tgname = 'buddy_admin_audit_mutation'
      and t.tgrelid = 'public.user_roles'::regclass
      and not t.tgisinternal
  ) then
    raise exception 'The user_roles audit trigger is missing; reapply admin-permissions.sql first';
  end if;
end;
$$;

alter table public.admin_audit_log add column if not exists metadata jsonb;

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

create or replace function public.buddy_admin_search_members(
  p_query text,
  p_limit integer default 25
)
returns table(
  user_id uuid,
  full_name text,
  username text,
  email text,
  staff_role text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_query text := btrim(coalesce(p_query, ''));
begin
  if v_actor_id is null or not exists (
    select 1 from public.user_roles ur
    where ur.user_id = v_actor_id and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can search registered members for staff management'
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
    coalesce(
      nullif(btrim(p.username), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'username'), '')
    ),
    u.email::text,
    ur.role
  from auth.users u
  left join public.profiles p on p.id = u.id
  left join public.user_roles ur on ur.user_id = u.id
  where u.id::text = v_query
    or coalesce(u.email, '') ilike '%' || v_query || '%'
    or coalesce(p.full_name, '') ilike '%' || v_query || '%'
    or coalesce(p.username, '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'full_name', '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'name', '') ilike '%' || v_query || '%'
    or coalesce(u.raw_user_meta_data ->> 'username', '') ilike '%' || v_query || '%'
  order by (ur.role is null), lower(coalesce(p.full_name, u.email, u.id::text))
  limit p_limit;
end;
$$;

create or replace function public.buddy_admin_staff_roster()
returns table(
  user_id uuid,
  role text,
  created_at timestamptz,
  created_by uuid,
  member_name text,
  member_email text,
  assigned_by_name text,
  assigned_by_email text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
begin
  if v_actor_id is null or not exists (
    select 1 from public.user_roles ur
    where ur.user_id = v_actor_id and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can view the staff roster'
      using errcode = '42501';
  end if;

  return query
  select
    ur.user_id,
    ur.role,
    ur.created_at,
    ur.created_by,
    coalesce(
      nullif(btrim(member_profile.full_name), ''),
      nullif(btrim(member.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(member.raw_user_meta_data ->> 'name'), ''),
      split_part(coalesce(member.email, ''), '@', 1),
      'Buddy member'
    ),
    member.email::text,
    case when ur.created_by is null and ur.role = 'owner' then 'Initial owner setup'
      when ur.created_by is null then 'Assignment metadata unavailable'
      else coalesce(
        nullif(btrim(assigner_profile.full_name), ''),
        nullif(btrim(assigner.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(assigner.raw_user_meta_data ->> 'name'), ''),
        split_part(coalesce(assigner.email, ''), '@', 1),
        ur.created_by::text
      )
    end,
    assigner.email::text
  from public.user_roles ur
  left join auth.users member on member.id = ur.user_id
  left join public.profiles member_profile on member_profile.id = ur.user_id
  left join auth.users assigner on assigner.id = ur.created_by
  left join public.profiles assigner_profile on assigner_profile.id = ur.created_by
  order by case ur.role
    when 'owner' then 1
    when 'admin' then 2
    when 'moderator' then 3
    else 4
  end, ur.created_at;
end;
$$;

create or replace function public.buddy_admin_set_role(target_user_id uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
begin
  if v_actor_id is null or not exists (
    select 1 from public.user_roles ur
    where ur.user_id = v_actor_id and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can assign staff roles'
      using errcode = '42501';
  end if;
  if new_role is null or new_role not in ('admin', 'moderator', 'reviewer') then
    raise exception 'Choose admin, moderator, or reviewer'
      using errcode = '22023';
  end if;
  if target_user_id is null or target_user_id = v_actor_id then
    raise exception 'The owner cannot change their own role here'
      using errcode = '42501';
  end if;
  if target_user_id = v_owner_id or exists (
    select 1 from public.user_roles ur
    where ur.user_id = target_user_id and ur.role = 'owner'
  ) then
    raise exception 'The Buddy owner account is protected from staff role changes'
      using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users u where u.id = target_user_id) then
    raise exception 'No Auth user exists with that UUID'
      using errcode = 'P0002';
  end if;

  insert into public.user_roles(user_id, role, created_at, created_by)
  values (target_user_id, new_role, now(), v_actor_id)
  on conflict (user_id) do update
    set role = excluded.role,
        created_at = excluded.created_at,
        created_by = excluded.created_by;
end;
$$;

create or replace function public.buddy_admin_remove_role(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
begin
  if v_actor_id is null or not exists (
    select 1 from public.user_roles ur
    where ur.user_id = v_actor_id and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can remove staff roles'
      using errcode = '42501';
  end if;
  if target_user_id is null or target_user_id = v_actor_id or target_user_id = v_owner_id then
    raise exception 'The Buddy owner account is protected from staff role removal'
      using errcode = '42501';
  end if;

  delete from public.user_roles
  where user_id = target_user_id and role <> 'owner';
end;
$$;

revoke all on function public.buddy_admin_search_members(text, integer) from public, anon;
revoke all on function public.buddy_admin_staff_roster() from public, anon;
revoke all on function public.buddy_admin_set_role(uuid, text) from public, anon;
revoke all on function public.buddy_admin_remove_role(uuid) from public, anon;
grant execute on function public.buddy_admin_search_members(text, integer) to authenticated;
grant execute on function public.buddy_admin_staff_roster() to authenticated;
grant execute on function public.buddy_admin_set_role(uuid, text) to authenticated;
grant execute on function public.buddy_admin_remove_role(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
