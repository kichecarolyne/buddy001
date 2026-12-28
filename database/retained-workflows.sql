-- Buddy retained community workflows: poll voting and aggregate poll results.
-- Run after schema.sql and policies.sql. Review existing policies before applying.

alter table public.poll_votes enable row level security;

-- Authenticated members may read votes for polls they are allowed to see so the
-- client can display totals and percentages. RLS on community_polls remains the
-- visibility gate for the parent poll.
drop policy if exists "Members can read votes for visible polls" on public.poll_votes;
create policy "Members can read votes for visible polls"
  on public.poll_votes for select to authenticated
  using (exists (
    select 1 from public.community_polls p
    where p.id = poll_votes.poll_id
  ));

-- One vote per member/poll is also enforced by the primary key on
-- (poll_id,user_id). A vote must target an option belonging to that poll,
-- and voting closes at closes_at.
drop policy if exists "Members can vote in open visible polls" on public.poll_votes;
create policy "Members can vote in open visible polls"
  on public.poll_votes for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1
      from public.community_polls p
      join public.poll_options o on o.poll_id = p.id
      join public.communities c on c.id = p.community_id
      where p.id = poll_votes.poll_id
        and o.id = poll_votes.option_id
        and (p.closes_at is null or p.closes_at > now())
        and (c.privacy = 'public' or c.owner_id = (select auth.uid()) or exists (
          select 1 from public.community_members cm
          where cm.community_id = c.id
            and cm.user_id = (select auth.uid())
            and cm.status = 'active'
        ))
    )
  );

-- No UPDATE or DELETE policy: votes are final to prevent vote manipulation.
grant select, insert on public.poll_votes to authenticated;
revoke update, delete on public.poll_votes from anon, authenticated;

create index if not exists poll_votes_poll_option_idx
  on public.poll_votes(poll_id, option_id);
create index if not exists community_polls_created_idx
  on public.community_polls(created_at desc);

notify pgrst, 'reload schema';
