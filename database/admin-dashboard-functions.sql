-- Apply AFTER database/admin-roles.sql as the Supabase project owner.
-- The browser never receives permission to write directly to user_roles.

create or replace function public.buddy_admin_list_roles()
returns table(user_id uuid, role text, created_at timestamptz, created_by uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can view the staff roster';
  end if;
  return query
    select ur.user_id, ur.role, ur.created_at, ur.created_by
    from public.user_roles ur
    order by case ur.role when 'owner' then 1 when 'admin' then 2 when 'moderator' then 3 else 4 end,
             ur.created_at;
end;
$$;

create or replace function public.buddy_admin_set_role(target_user_id uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
begin
  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can assign staff roles';
  end if;
  if new_role is null or new_role not in ('admin','moderator','reviewer') then
    raise exception 'Choose admin, moderator, or reviewer';
  end if;
  if target_user_id is null or target_user_id = (select auth.uid()) then
    raise exception 'The owner cannot change their own role here';
  end if;
  if target_user_id = v_owner_id or exists (
    select 1 from public.user_roles ur
    where ur.user_id = target_user_id and ur.role = 'owner'
  ) then
    raise exception 'The Buddy owner account is protected from staff role changes';
  end if;
  if not exists (select 1 from auth.users u where u.id = target_user_id) then
    raise exception 'No Auth user exists with that UUID';
  end if;
  insert into public.user_roles(user_id, role, created_at, created_by)
  values (target_user_id, new_role, now(), (select auth.uid()))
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
  v_owner_id constant uuid := 'ad8699a9-7db3-4423-928b-b93b5906378c';
begin
  if not exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid()) and ur.role = 'owner'
  ) then
    raise exception 'Only the Buddy owner can remove staff roles';
  end if;
  if target_user_id is null or target_user_id = (select auth.uid()) or target_user_id = v_owner_id then
    raise exception 'The Buddy owner account is protected from staff role removal';
  end if;
  delete from public.user_roles where user_id = target_user_id and role <> 'owner';
end;
$$;

revoke all on function public.buddy_admin_list_roles() from public;
revoke all on function public.buddy_admin_set_role(uuid,text) from public;
revoke all on function public.buddy_admin_remove_role(uuid) from public;
grant execute on function public.buddy_admin_list_roles() to authenticated;
grant execute on function public.buddy_admin_set_role(uuid,text) to authenticated;
grant execute on function public.buddy_admin_remove_role(uuid) to authenticated;
notify pgrst, 'reload schema';
