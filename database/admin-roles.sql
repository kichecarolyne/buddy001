-- Buddy role-based administration. Run as Supabase project owner in SQL Editor.
-- IMPORTANT: replace the UUID in the final INSERT with YOUR verified auth.users.id.

create table if not exists public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','moderator','reviewer')),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null
);

alter table public.user_roles enable row level security;
revoke all on public.user_roles from anon, authenticated;
grant select on public.user_roles to authenticated;

-- Users can see only their own role; administrators can see the role roster.
drop policy if exists "Users can read own role" on public.user_roles;
create policy "Users can read own role" on public.user_roles
  for select to authenticated using (user_id = auth.uid());

create or replace function public.buddy_my_admin_role()
returns text
language sql stable security definer
set search_path = ''
as $$
  select ur.role from public.user_roles ur where ur.user_id = (select auth.uid())
$$;

create or replace function public.buddy_has_admin_access()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role in ('owner','admin','moderator','reviewer')
  )
$$;

create or replace function public.buddy_is_owner_or_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles ur
    where ur.user_id = (select auth.uid())
      and ur.role in ('owner','admin')
  )
$$;

revoke all on function public.buddy_my_admin_role() from public;
revoke all on function public.buddy_has_admin_access() from public;
revoke all on function public.buddy_is_owner_or_admin() from public;
grant execute on function public.buddy_my_admin_role() to authenticated;
grant execute on function public.buddy_has_admin_access() to authenticated;
grant execute on function public.buddy_is_owner_or_admin() to authenticated;

-- No client-side INSERT/UPDATE/DELETE policy is intentionally provided.
-- Assign or change roles only from the SQL Editor as the project owner.

-- STEP 1: find the account UUID in Authentication > Users.
-- STEP 2: replace the UUID below, then uncomment and run this statement.
-- insert into public.user_roles (user_id, role)
-- values ('00000000-0000-0000-0000-000000000000', 'owner')
-- on conflict (user_id) do update set role = excluded.role;

-- To promote another trusted account, run as project owner:
-- insert into public.user_roles (user_id, role, created_by)
-- values ('TARGET-AUTH-USER-UUID', 'admin', 'YOUR-OWNER-UUID')
-- on conflict (user_id) do update set role = excluded.role, created_by = excluded.created_by;

notify pgrst, 'reload schema';
