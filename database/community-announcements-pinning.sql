-- Buddy community announcements and pinned discussions.
-- Apply after schema.sql and policies.sql.

alter table public.discussions
  add column if not exists is_pinned boolean not null default false;

create table if not exists public.community_announcements (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 180),
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index if not exists community_announcements_recent_idx
  on public.community_announcements (community_id, created_at desc);
create index if not exists discussions_pinned_recent_idx
  on public.discussions (is_pinned, updated_at desc) where is_pinned = true;

alter table public.community_announcements enable row level security;
revoke all on public.community_announcements from public, anon, authenticated;
grant select on public.community_announcements to authenticated;
drop policy if exists "Members read accessible community announcements" on public.community_announcements;
create policy "Members read accessible community announcements"
  on public.community_announcements for select to authenticated
  using (public.buddy_can_view_community(community_id));

create or replace function public.buddy_publish_community_announcement(
  p_community_id uuid, p_title text, p_body text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid; v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'Sign in to publish an announcement.'; end if;
  if char_length(btrim(coalesce(p_title,''))) not between 1 and 180 then raise exception 'Title must be between 1 and 180 characters.'; end if;
  if char_length(btrim(coalesce(p_body,''))) not between 1 and 5000 then raise exception 'Announcement must be between 1 and 5000 characters.'; end if;
  if not exists (
    select 1 from public.community_members cm
    where cm.community_id=p_community_id and cm.user_id=v_uid
      and cm.status='active' and cm.role in ('owner','admin','moderator')
  ) and not exists (
    select 1 from public.user_roles ur where ur.user_id=v_uid and ur.role in ('owner','admin','moderator')
  ) then raise exception 'Only community owners, admins, moderators or Buddy moderators can publish announcements.'; end if;
  insert into public.community_announcements(community_id,author_id,title,body)
  values(p_community_id,v_uid,btrim(p_title),btrim(p_body)) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.buddy_set_discussion_pinned(p_discussion_id uuid, p_is_pinned boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_uid uuid := (select auth.uid()); v_community uuid;
begin
  if v_uid is null then raise exception 'Sign in to manage pinned discussions.'; end if;
  select community_id into v_community from public.discussions where id=p_discussion_id;
  if v_community is null then raise exception 'Discussion not found.'; end if;
  if not exists (
    select 1 from public.community_members cm where cm.community_id=v_community
      and cm.user_id=v_uid and cm.status='active' and cm.role in ('owner','admin','moderator')
  ) and not exists (
    select 1 from public.user_roles ur where ur.user_id=v_uid and ur.role in ('owner','admin','moderator')
  ) then raise exception 'You do not have permission to pin discussions in this community.'; end if;
  update public.discussions set is_pinned=coalesce(p_is_pinned,false), updated_at=now() where id=p_discussion_id;
end;
$$;
revoke all on function public.buddy_publish_community_announcement(uuid,text,text) from public, anon;
revoke all on function public.buddy_set_discussion_pinned(uuid,boolean) from public, anon;
grant execute on function public.buddy_publish_community_announcement(uuid,text,text) to authenticated;
grant execute on function public.buddy_set_discussion_pinned(uuid,boolean) to authenticated;
notify pgrst, 'reload schema';
