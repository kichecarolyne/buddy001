-- Buddy overall challenge leaderboard and member personal ranking.
-- Apply AFTER challenge-popularity-voting.sql and challenge-public-one-entry-voting.sql.
-- Score: 100 points for each finalized challenge win + 1 point per valid vote
-- received across finalized challenges. Likes, comments, and shares never count.

begin;

do $$
begin
  if to_regclass('public.challenges') is null
     or to_regclass('public.challenge_submissions') is null
     or to_regclass('public.challenge_votes') is null
     or to_regclass('public.challenge_winners') is null
     or to_regclass('public.profiles') is null then
    raise exception 'Apply challenge voting, winner, and member profile migrations before challenge-overall-leaderboard.sql';
  end if;
end $$;

create or replace function public.buddy_challenge_overall_leaderboard(p_limit integer default 50)
returns table(
  member_rank bigint,
  user_id uuid,
  username text,
  full_name text,
  challenge_wins bigint,
  total_votes bigint,
  total_points bigint,
  rewards_earned bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with entry_totals as (
    select
      cs.user_id,
      cs.id as submission_id,
      cs.challenge_id,
      count(v.id)::bigint as votes_received,
      (w.submission_id = cs.id and w.winner_id = cs.user_id) as is_winner,
      case when w.submission_id = cs.id and w.winner_id = cs.user_id
        then w.reward_coins else 0 end::bigint as reward_earned
    from public.challenge_submissions cs
    join public.challenge_winners w on w.challenge_id = cs.challenge_id
    left join public.challenge_votes v
      on v.challenge_id = cs.challenge_id and v.submission_id = cs.id
    where cs.review_status = 'approved'
      and cs.publish_consent = true
      and cs.visibility = 'public'
    group by cs.user_id, cs.id, cs.challenge_id, w.submission_id, w.winner_id, w.reward_coins
  ),
  member_totals as (
    select
      e.user_id,
      (count(*) filter (where e.is_winner))::bigint as challenge_wins,
      coalesce(sum(e.votes_received), 0)::bigint as total_votes,
      ((count(*) filter (where e.is_winner))::bigint * 100
        + coalesce(sum(e.votes_received), 0)::bigint)::bigint as total_points,
      coalesce(sum(e.reward_earned), 0)::bigint as rewards_earned
    from entry_totals e
    group by e.user_id
  ),
  ranked as (
    select
      row_number() over (
        order by m.total_points desc, m.challenge_wins desc,
                 m.total_votes desc, lower(p.username), m.user_id
      )::bigint as member_rank,
      m.user_id,
      p.username,
      p.full_name,
      m.challenge_wins,
      m.total_votes,
      m.total_points,
      m.rewards_earned
    from member_totals m
    join public.profiles p on p.id = m.user_id
  )
  select r.member_rank, r.user_id, r.username, r.full_name,
         r.challenge_wins, r.total_votes, r.total_points, r.rewards_earned
  from ranked r
  where r.member_rank <= greatest(1, least(coalesce(p_limit, 50), 200))
     or r.user_id = (select auth.uid())
  order by r.member_rank;
$$;

revoke all on function public.buddy_challenge_overall_leaderboard(integer) from public, anon;
grant execute on function public.buddy_challenge_overall_leaderboard(integer) to authenticated;

notify pgrst, 'reload schema';
commit;
