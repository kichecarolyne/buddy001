-- Buddy production readiness diagnostics (READ ONLY).
-- Run in Supabase SQL Editor using an appropriately privileged project account.
-- This script reports object/RLS/policy/function state; it does not modify schema or data.

with required_tables(table_name) as (
  values
    ('profiles'), ('posts'), ('post_comments'), ('follows'), ('messages'),
    ('communities'), ('community_members'), ('discussions'), ('discussion_comments'),
    ('community_polls'), ('poll_options'), ('poll_votes'),
    ('challenges'), ('challenge_submissions'), ('challenge_votes'),
    ('challenge_reward_escrows'), ('challenge_winners'),
    ('buddy_coin_ledger'), ('wallet_payment_orders'), ('wallet_transfers'),
    ('wallet_withdrawal_requests'), ('wallet_transaction_fees'),
    ('user_roles'), ('admin_audit_log'), ('content_reports'),
    ('content_moderation_history'), ('notifications')
)
select r.table_name,
       (c.oid is not null) as exists,
       coalesce(c.relrowsecurity, false) as rls_enabled,
       coalesce(c.relforcerowsecurity, false) as rls_forced,
       coalesce(p.policy_count, 0) as policy_count
from required_tables r
left join pg_class c on c.oid = to_regclass('public.' || r.table_name)
left join lateral (
  select count(*)::int as policy_count
  from pg_policies pp
  where pp.schemaname = 'public' and pp.tablename = r.table_name
) p on true
order by r.table_name;

-- Critical RPC presence. NULL means the named signature is not installed.
select fn.signature, to_regprocedure(fn.signature) as installed_function
from (values
  ('public.buddy_my_admin_role()'),
  ('public.buddy_has_admin_access()'),
  ('public.buddy_wallet_transfer(uuid,bigint,text,uuid)'),
  ('public.buddy_wallet_credit_payment(uuid,text,jsonb)'),
  ('public.buddy_wallet_request_withdrawal(uuid,bigint,text,text,text,numeric,numeric)'),
  ('public.buddy_wallet_resolve_withdrawal(uuid,text,text,text)'),
  ('public.buddy_cast_challenge_vote(uuid)'),
  ('public.buddy_challenge_voting_gallery(uuid)'),
  ('public.buddy_owner_finalize_challenge_winner(uuid)'),
  ('public.buddy_owner_refund_challenge_escrow(uuid,text)'),
  ('public.buddy_create_funded_challenge(text,text,timestamptz,timestamptz,bigint)')
) as fn(signature);

-- Privileges on critical wallet tables for anon/authenticated.
select table_name, grantee, privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in ('buddy_coin_ledger','wallet_payment_orders','wallet_transfers',
                     'wallet_withdrawal_requests','wallet_transaction_fees',
                     'challenge_reward_escrows','challenge_winners')
  and grantee in ('anon','authenticated')
order by table_name, grantee, privilege_type;

-- RLS policies on the critical money/challenge tables, including USING/WITH CHECK.
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('buddy_coin_ledger','wallet_payment_orders','wallet_transfers',
                    'wallet_withdrawal_requests','wallet_transaction_fees',
                    'challenge_reward_escrows','challenge_winners','challenge_votes')
order by tablename, policyname;
