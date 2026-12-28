-- Buddy member blocking. Apply after member_profiles.sql and messages.sql.
-- Blocking is symmetric for interaction: either party's block prevents follows and messages.
create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint user_blocks_no_self_block check (blocker_id <> blocked_id)
);
create index if not exists user_blocks_blocked_idx on public.user_blocks(blocked_id);
alter table public.user_blocks enable row level security;
revoke all on public.user_blocks from public, anon, authenticated;
grant select, insert, delete on public.user_blocks to authenticated;
drop policy if exists "Members view own blocks" on public.user_blocks;
create policy "Members view own blocks" on public.user_blocks for select to authenticated using (blocker_id = auth.uid());
drop policy if exists "Members block others" on public.user_blocks;
create policy "Members block others" on public.user_blocks for insert to authenticated with check (blocker_id = auth.uid() and blocked_id <> auth.uid());
drop policy if exists "Members unblock others" on public.user_blocks;
create policy "Members unblock others" on public.user_blocks for delete to authenticated using (blocker_id = auth.uid());

create or replace function public.buddy_is_blocked_between(p_a uuid, p_b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b)
       or (b.blocker_id = p_b and b.blocked_id = p_a)
  );
$$;
revoke all on function public.buddy_is_blocked_between(uuid,uuid) from public, anon;
grant execute on function public.buddy_is_blocked_between(uuid,uuid) to authenticated;

-- Rebuild follow policies so blocks are enforced by the database, not just the UI.
drop policy if exists "Members follow as themselves" on public.follows;
create policy "Members follow as themselves" on public.follows for insert to authenticated
with check (follower_id = auth.uid() and following_id <> auth.uid()
  and not public.buddy_is_blocked_between(follower_id, following_id));
drop policy if exists "Profile owners approve follow requests" on public.follows;
create policy "Profile owners approve follow requests" on public.follows for update to authenticated
using (following_id = auth.uid() and status = 'pending'
  and not public.buddy_is_blocked_between(follower_id, following_id))
with check (following_id = auth.uid() and status = 'active'
  and not public.buddy_is_blocked_between(follower_id, following_id));

-- Rebuild message access policies so blocked pairs cannot read or send messages.
drop policy if exists "Recipients mark messages read" on public.messages;
create policy "Recipients mark messages read" on public.messages for update to authenticated
using (recipient_id = auth.uid() and not public.buddy_is_blocked_between(sender_id, recipient_id))
with check (recipient_id = auth.uid() and not public.buddy_is_blocked_between(sender_id, recipient_id));
drop policy if exists "Senders edit own messages" on public.messages;
create policy "Senders edit own messages" on public.messages for update to authenticated
using (sender_id = auth.uid() and deleted_at is null and not public.buddy_is_blocked_between(sender_id, recipient_id))
with check (sender_id = auth.uid() and deleted_at is null and not public.buddy_is_blocked_between(sender_id, recipient_id));

drop policy if exists "Members read their own messages" on public.messages;
create policy "Members read their own messages" on public.messages for select to authenticated
using ((sender_id = auth.uid() or recipient_id = auth.uid())
  and not public.buddy_is_blocked_between(sender_id, recipient_id));
drop policy if exists "Members message accepted connections" on public.messages;
create policy "Members message accepted connections" on public.messages for insert to authenticated
with check (sender_id = auth.uid() and recipient_id <> auth.uid()
  and not public.buddy_is_blocked_between(sender_id, recipient_id)
  and exists (
    select 1 from public.follows f where f.status = 'active'
      and ((f.follower_id = auth.uid() and f.following_id = messages.recipient_id)
        or (f.following_id = auth.uid() and f.follower_id = messages.recipient_id))
  ));

notify pgrst, 'reload schema';
