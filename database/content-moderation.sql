-- Buddy report queue and reversible content moderation.
-- Apply after database/admin-permissions.sql and database/member-management.sql.
-- Existing content is preserved; moderation hides/restores records instead of deleting them.

begin;

do $$
declare
  v_table text;
begin
  if to_regclass('public.posts') is null
    or to_regclass('public.post_comments') is null
    or to_regclass('public.discussions') is null
    or to_regclass('public.discussion_comments') is null
    or to_regclass('public.challenge_comments') is null
    or to_regclass('public.admin_audit_log') is null
    or to_regclass('public.member_enforcement_history') is null then
    raise exception 'Apply feed, comment, community, admin-permissions, and member-management migrations first';
  end if;

  foreach v_table in array array[
    'posts', 'post_comments', 'discussions', 'discussion_comments', 'challenge_comments'
  ]
  loop
    execute format(
      'alter table public.%I add column if not exists is_hidden boolean not null default false',
      v_table
    );
    execute format(
      'alter table public.%I add column if not exists moderation_reason text',
      v_table
    );
    execute format(
      'alter table public.%I add column if not exists moderated_by uuid references auth.users(id) on delete set null',
      v_table
    );
    execute format(
      'alter table public.%I add column if not exists moderated_at timestamptz',
      v_table
    );
  end loop;
end;
$$;

create table if not exists public.content_reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  content_type text not null check (content_type in (
    'post', 'post_comment', 'discussion', 'discussion_comment', 'challenge_comment'
  )),
  target_id uuid not null,
  reason text not null check (length(btrim(reason)) between 2 and 1000),
  details text check (details is null or length(details) <= 2000),
  status text not null default 'open' check (status in (
    'open', 'reviewing', 'escalated', 'resolved', 'dismissed'
  )),
  resolution text,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists content_reports_queue_idx
  on public.content_reports (status, created_at desc);
create index if not exists content_reports_target_idx
  on public.content_reports (content_type, target_id, created_at desc);
create unique index if not exists content_reports_one_active_per_reporter_idx
  on public.content_reports (reporter_id, content_type, target_id)
  where status in ('open', 'reviewing', 'escalated');

alter table public.content_reports enable row level security;
revoke all on table public.content_reports from public, anon, authenticated;
grant select on table public.content_reports to authenticated;

drop policy if exists "Buddy staff read content reports" on public.content_reports;
create policy "Buddy staff read content reports"
  on public.content_reports for select to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy reporters read own reports" on public.content_reports;
create policy "Buddy reporters read own reports"
  on public.content_reports for select to authenticated
  using (reporter_id = (select auth.uid()));
drop policy if exists "Buddy content report privacy fence" on public.content_reports;
create policy "Buddy content report privacy fence"
  on public.content_reports as restrictive for select to authenticated
  using (
    reporter_id = (select auth.uid())
    or public.buddy_can_moderate_content()
  );

create table if not exists public.content_moderation_history (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  content_type text not null check (content_type in (
    'post', 'post_comment', 'discussion', 'discussion_comment', 'challenge_comment'
  )),
  target_id uuid not null,
  report_id bigint references public.content_reports(id) on delete set null,
  action text not null check (action in ('hidden', 'restored', 'report_reviewed')),
  reason text not null,
  created_at timestamptz not null default now()
);

create index if not exists content_moderation_history_target_idx
  on public.content_moderation_history (content_type, target_id, created_at desc);

alter table public.content_moderation_history enable row level security;
revoke all on table public.content_moderation_history from public, anon, authenticated;
grant select on table public.content_moderation_history to authenticated;
drop policy if exists "Buddy staff read content moderation history" on public.content_moderation_history;
create policy "Buddy staff read content moderation history"
  on public.content_moderation_history for select to authenticated
  using (public.buddy_can_moderate_content());
drop policy if exists "Buddy content history privacy fence" on public.content_moderation_history;
create policy "Buddy content history privacy fence"
  on public.content_moderation_history as restrictive for select to authenticated
  using (public.buddy_can_moderate_content());

drop trigger if exists buddy_admin_audit_mutation on public.content_reports;
create trigger buddy_admin_audit_mutation
  after insert or update or delete on public.content_reports
  for each row execute function public.buddy_audit_admin_mutation();
drop trigger if exists buddy_admin_audit_mutation on public.content_moderation_history;
create trigger buddy_admin_audit_mutation
  after insert or update or delete on public.content_moderation_history
  for each row execute function public.buddy_audit_admin_mutation();

-- Public visitors cannot read hidden content; authors and moderation staff can.
do $$
declare
  v_table text;
  v_author_column text;
begin
  foreach v_table in array array[
    'posts', 'post_comments', 'discussions', 'discussion_comments', 'challenge_comments'
  ]
  loop
    v_author_column := case v_table
      when 'discussions' then 'author_id'
      when 'discussion_comments' then 'author_id'
      else 'user_id'
    end;
    execute format('drop policy if exists "Buddy hidden content anonymous fence" on public.%I', v_table);
    execute format(
      'create policy "Buddy hidden content anonymous fence" on public.%I as restrictive for select to anon using (not is_hidden)',
      v_table
    );
    execute format('drop policy if exists "Buddy hidden content member fence" on public.%I', v_table);
    execute format(
      'create policy "Buddy hidden content member fence" on public.%I as restrictive for select to authenticated using (not is_hidden or public.buddy_can_moderate_content() or %I = (select auth.uid()))',
      v_table, v_author_column
    );
  end loop;
end;
$$;

create or replace function public.buddy_report_content(
  p_content_type text,
  p_target_id uuid,
  p_reason text,
  p_details text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_exists boolean := false;
  v_report_id bigint;
begin
  if v_actor_id is null or not public.buddy_member_is_active() then
    raise exception 'Sign in with an active Buddy account to report content'
      using errcode = '42501';
  end if;
  if p_content_type is null or p_content_type not in (
    'post', 'post_comment', 'discussion', 'discussion_comment', 'challenge_comment'
  ) or p_target_id is null then
    raise exception 'Choose a supported Buddy post, comment, or community contribution'
      using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 2 or length(p_reason) > 1000 then
    raise exception 'Provide a report reason between 2 and 1000 characters'
      using errcode = '22023';
  end if;
  if p_details is not null and length(p_details) > 2000 then
    raise exception 'Report details cannot exceed 2000 characters'
      using errcode = '22023';
  end if;

  case p_content_type
    when 'post' then select exists(select 1 from public.posts where id = p_target_id) into v_exists;
    when 'post_comment' then select exists(select 1 from public.post_comments where id = p_target_id) into v_exists;
    when 'discussion' then select exists(select 1 from public.discussions where id = p_target_id) into v_exists;
    when 'discussion_comment' then select exists(select 1 from public.discussion_comments where id = p_target_id) into v_exists;
    when 'challenge_comment' then select exists(select 1 from public.challenge_comments where id = p_target_id) into v_exists;
  end case;
  if not v_exists then
    raise exception 'The Buddy content could not be found'
      using errcode = 'P0002';
  end if;

  if exists (
    select 1 from public.content_reports cr
    where cr.reporter_id = v_actor_id
      and cr.content_type = p_content_type
      and cr.target_id = p_target_id
      and cr.status in ('open', 'reviewing', 'escalated')
  ) then
    raise exception 'You already have an active report for this content'
      using errcode = '23505';
  end if;

  insert into public.content_reports(reporter_id, content_type, target_id, reason, details)
  values (v_actor_id, p_content_type, p_target_id, btrim(p_reason), nullif(btrim(p_details), ''))
  returning id into v_report_id;
  return v_report_id;
end;
$$;

create or replace function public.buddy_admin_report_queue(
  p_status text default null,
  p_limit integer default 50,
  p_content_type text default null
)
returns table(
  report_id bigint,
  content_type text,
  target_id uuid,
  target_author_id uuid,
  target_text text,
  media_url text,
  media_type text,
  target_is_hidden boolean,
  moderation_reason text,
  reporter_id uuid,
  report_reason text,
  report_details text,
  report_status text,
  resolution text,
  created_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.buddy_member_is_active()
    or not public.buddy_can_moderate_content() then
    raise exception 'Only Buddy moderation staff can view reported content'
      using errcode = '42501';
  end if;
  if p_status is not null and p_status not in (
    'all', 'open', 'reviewing', 'escalated', 'resolved', 'dismissed'
  ) then
    raise exception 'Choose a valid report status'
      using errcode = '22023';
  end if;
  if p_content_type is not null and p_content_type not in (
    'all', 'post', 'post_comment', 'discussion', 'discussion_comment', 'challenge_comment'
  ) then
    raise exception 'Choose a valid reported content type'
      using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Report queue limit must be between 1 and 100'
      using errcode = '22023';
  end if;

  return query
  with report_targets as (
    select 'post'::text as content_type, p.id as target_id, p.user_id as author_id,
      p.content::text as target_text, p.media_url::text as media_url, p.media_type::text as media_type,
      p.is_hidden, p.moderation_reason
    from public.posts p
    union all
    select 'post_comment', pc.id, pc.user_id, pc.body::text, null::text, null::text,
      pc.is_hidden, pc.moderation_reason
    from public.post_comments pc
    union all
    select 'discussion', d.id, d.author_id, concat_ws(E'\n', d.title, d.body)::text,
      null::text, null::text, d.is_hidden, d.moderation_reason
    from public.discussions d
    union all
    select 'discussion_comment', dc.id, dc.author_id, dc.body::text, null::text, null::text,
      dc.is_hidden, dc.moderation_reason
    from public.discussion_comments dc
    union all
    select 'challenge_comment', cc.id, cc.user_id, cc.body::text, null::text, null::text,
      cc.is_hidden, cc.moderation_reason
    from public.challenge_comments cc
  )
  select
    cr.id, cr.content_type, cr.target_id, rt.author_id, rt.target_text, rt.media_url, rt.media_type,
    coalesce(rt.is_hidden, false), rt.moderation_reason, cr.reporter_id, cr.reason, cr.details,
    cr.status, cr.resolution, cr.created_at, cr.reviewed_by, cr.reviewed_at
  from public.content_reports cr
  left join report_targets rt
    on rt.content_type = cr.content_type and rt.target_id = cr.target_id
  where (p_status is null or p_status = 'all' or cr.status = p_status)
    and (p_content_type is null or p_content_type = 'all' or cr.content_type = p_content_type)
  order by case cr.status when 'escalated' then 1 when 'open' then 2 when 'reviewing' then 3 else 4 end,
    cr.created_at desc
  limit p_limit;
end;
$$;

create or replace function public.buddy_admin_review_content_report(
  p_report_id bigint,
  p_status text,
  p_resolution text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_report public.content_reports%rowtype;
  v_resolution text := nullif(btrim(p_resolution), '');
begin
  if v_actor_id is null or not public.buddy_member_is_active()
    or not public.buddy_can_moderate_content() then
    raise exception 'Only Buddy moderation staff can update reports'
      using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('reviewing', 'escalated', 'resolved', 'dismissed') then
    raise exception 'Choose reviewing, escalated, resolved, or dismissed'
      using errcode = '22023';
  end if;
  if p_status = 'dismissed' and not public.buddy_can_manage_members() then
    raise exception 'Only an Admin or Owner can dismiss a report'
      using errcode = '42501';
  end if;
  if p_status in ('escalated', 'resolved', 'dismissed')
    and (v_resolution is null or length(v_resolution) < 2 or length(v_resolution) > 2000) then
    raise exception 'Provide a resolution or escalation reason'
      using errcode = '22023';
  end if;
  if v_resolution is not null and length(v_resolution) > 2000 then
    raise exception 'Report resolution cannot exceed 2000 characters'
      using errcode = '22023';
  end if;

  select * into v_report
  from public.content_reports
  where id = p_report_id
  for update;
  if not found then
    raise exception 'The content report was not found'
      using errcode = 'P0002';
  end if;
  if v_report.status in ('resolved', 'dismissed') then
    raise exception 'This report is already closed'
      using errcode = '55000';
  end if;

  update public.content_reports
  set status = p_status,
      resolution = v_resolution,
      reviewed_by = v_actor_id,
      reviewed_at = now(),
      updated_at = now()
  where id = p_report_id;

  insert into public.content_moderation_history(
    actor_id, content_type, target_id, report_id, action, reason
  ) values (
    v_actor_id, v_report.content_type, v_report.target_id, v_report.id,
    'report_reviewed', coalesce(v_resolution, p_status)
  );
end;
$$;

create or replace function public.buddy_admin_moderate_content(
  p_content_type text,
  p_target_id uuid,
  p_action text,
  p_reason text,
  p_report_id bigint default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_rows bigint := 0;
begin
  if v_actor_id is null or not public.buddy_member_is_active()
    or not public.buddy_can_moderate_content() then
    raise exception 'Only Buddy moderation staff can hide or restore content'
      using errcode = '42501';
  end if;
  if p_content_type is null or p_content_type not in (
    'post', 'post_comment', 'discussion', 'discussion_comment', 'challenge_comment'
  ) or p_target_id is null then
    raise exception 'Choose a supported Buddy post, comment, or community contribution'
      using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('hide', 'restore') then
    raise exception 'Choose hide or restore'
      using errcode = '22023';
  end if;
  if p_reason is null or length(btrim(p_reason)) < 2 or length(p_reason) > 1000 then
    raise exception 'Provide a moderation reason between 2 and 1000 characters'
      using errcode = '22023';
  end if;
  if p_report_id is not null and not exists (
    select 1 from public.content_reports cr
    where cr.id = p_report_id
      and cr.content_type = p_content_type
      and cr.target_id = p_target_id
  ) then
    raise exception 'The report does not match the selected content'
      using errcode = '22023';
  end if;

  case p_content_type
    when 'post' then
      update public.posts
      set is_hidden = (p_action = 'hide'),
          moderation_reason = case when p_action = 'hide' then btrim(p_reason) else null end,
          moderated_by = v_actor_id, moderated_at = now()
      where id = p_target_id and is_hidden <> (p_action = 'hide');
      get diagnostics v_rows = row_count;
    when 'post_comment' then
      update public.post_comments
      set is_hidden = (p_action = 'hide'),
          moderation_reason = case when p_action = 'hide' then btrim(p_reason) else null end,
          moderated_by = v_actor_id, moderated_at = now()
      where id = p_target_id and is_hidden <> (p_action = 'hide');
      get diagnostics v_rows = row_count;
    when 'discussion' then
      update public.discussions
      set is_hidden = (p_action = 'hide'),
          moderation_reason = case when p_action = 'hide' then btrim(p_reason) else null end,
          moderated_by = v_actor_id, moderated_at = now()
      where id = p_target_id and is_hidden <> (p_action = 'hide');
      get diagnostics v_rows = row_count;
    when 'discussion_comment' then
      update public.discussion_comments
      set is_hidden = (p_action = 'hide'),
          moderation_reason = case when p_action = 'hide' then btrim(p_reason) else null end,
          moderated_by = v_actor_id, moderated_at = now()
      where id = p_target_id and is_hidden <> (p_action = 'hide');
      get diagnostics v_rows = row_count;
    when 'challenge_comment' then
      update public.challenge_comments
      set is_hidden = (p_action = 'hide'),
          moderation_reason = case when p_action = 'hide' then btrim(p_reason) else null end,
          moderated_by = v_actor_id, moderated_at = now()
      where id = p_target_id and is_hidden <> (p_action = 'hide');
      get diagnostics v_rows = row_count;
  end case;

  if v_rows = 0 then
    raise exception 'Content was not found or already has the requested moderation state'
      using errcode = '55000';
  end if;

  insert into public.content_moderation_history(
    actor_id, content_type, target_id, report_id, action, reason
  ) values (
    v_actor_id, p_content_type, p_target_id, p_report_id,
    case when p_action = 'hide' then 'hidden' else 'restored' end, btrim(p_reason)
  );
end;
$$;

revoke all on function public.buddy_report_content(text, uuid, text, text) from public, anon;
revoke all on function public.buddy_admin_report_queue(text, integer, text) from public, anon;
revoke all on function public.buddy_admin_review_content_report(bigint, text, text) from public, anon;
revoke all on function public.buddy_admin_moderate_content(text, uuid, text, text, bigint) from public, anon;
grant execute on function public.buddy_report_content(text, uuid, text, text) to authenticated;
grant execute on function public.buddy_admin_report_queue(text, integer, text) to authenticated;
grant execute on function public.buddy_admin_review_content_report(bigint, text, text) to authenticated;
grant execute on function public.buddy_admin_moderate_content(text, uuid, text, text, bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
