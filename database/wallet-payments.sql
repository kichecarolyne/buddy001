-- Buddy Wallet migration (corrected)
-- Apply after schema.sql, member_profiles.sql and admin-permissions.sql.
-- 100 Buddy Coins (BC) = USD 1.00.
-- Every purchase, transfer and withdrawal attracts a 10% fee.
-- Payment provider credentials and callback verification belong in Supabase Edge Functions.
-- Never grant browser clients direct INSERT/UPDATE/DELETE access to buddy_coin_ledger.

begin;

-- ---------------------------------------------------------------------------
-- 0. Dependency checks
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.buddy_coin_ledger') is null then
    raise exception 'Missing public.buddy_coin_ledger. Apply schema.sql first.';
  end if;

  if to_regclass('public.profiles') is null then
    raise exception 'Missing public.profiles. Apply member_profiles.sql first.';
  end if;

  if to_regprocedure('public.buddy_can_manage_members()') is null then
    raise exception 'Missing buddy_can_manage_members(). Apply admin-permissions.sql first.';
  end if;

  if to_regprocedure('public.buddy_is_owner()') is null then
    raise exception 'Missing buddy_is_owner(). Apply the Buddy admin role functions first.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. Payment orders: created/updated only by trusted server-side code
-- cash_amount is the total amount charged (base + 10% fee).
-- coins are calculated from the base USD value at 100 BC = USD 1.
-- ---------------------------------------------------------------------------
create table if not exists public.wallet_payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('mpesa', 'paypal')),
  currency text not null check (currency in ('KES', 'USD')),
  cash_amount numeric(14,2) not null check (cash_amount > 0),
  base_cash_amount numeric(14,2) not null check (base_cash_amount > 0),
  fee_cash_amount numeric(14,2) not null check (fee_cash_amount >= 0),
  coins bigint not null check (coins > 0),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired')),
  idempotency_key uuid not null,
  provider_order_id text,
  merchant_request_id text,
  checkout_request_id text,
  provider_reference text,
  provider_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz,
  unique (user_id, provider, idempotency_key),
  check (cash_amount = base_cash_amount + fee_cash_amount),
  check (fee_cash_amount = round(base_cash_amount * 0.10, 2))
);

create unique index if not exists wallet_payment_orders_provider_order_idx
  on public.wallet_payment_orders(provider, provider_order_id)
  where provider_order_id is not null;

create unique index if not exists wallet_payment_orders_checkout_idx
  on public.wallet_payment_orders(checkout_request_id)
  where checkout_request_id is not null;

create index if not exists wallet_payment_orders_user_created_idx
  on public.wallet_payment_orders(user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. Member transfers
-- coins = amount delivered to recipient; sender pays coins + 10% fee.
-- Fee is rounded up to the next whole BC.
-- ---------------------------------------------------------------------------
create table if not exists public.wallet_transfers (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id) on delete restrict,
  recipient_id uuid not null references auth.users(id) on delete restrict,
  coins bigint not null check (coins > 0),
  fee_coins bigint not null check (fee_coins >= 0),
  note text not null default '' check (char_length(note) <= 160),
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  unique (sender_id, idempotency_key),
  check (sender_id <> recipient_id)
);

create index if not exists wallet_transfers_recipient_created_idx
  on public.wallet_transfers(recipient_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 3. Withdrawal requests
-- gross_cash_amount is before the fee; payout_amount is after the fee.
-- The server calculates the cash conversion using its configured exchange rate.
-- ---------------------------------------------------------------------------
create table if not exists public.wallet_withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  coins bigint not null check (coins > 0),
  payout_method text not null check (payout_method in ('mpesa', 'paypal')),
  payout_destination text not null,
  payout_currency text not null check (payout_currency in ('KES', 'USD')),
  payout_amount numeric(14,2) not null check (payout_amount > 0),
  gross_cash_amount numeric(14,2) not null check (gross_cash_amount > 0),
  fee_cash_amount numeric(14,2) not null check (fee_cash_amount >= 0),
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'processing', 'paid', 'rejected')),
  provider_reference text,
  admin_note text,
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  settled_at timestamptz,
  check (payout_amount = gross_cash_amount - fee_cash_amount),
  check (fee_cash_amount = round(gross_cash_amount * 0.10, 2))
);

create index if not exists wallet_withdrawals_user_created_idx
  on public.wallet_withdrawal_requests(user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 4. Fee audit register
-- ---------------------------------------------------------------------------
create table if not exists public.wallet_transaction_fees (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  transaction_type text not null
    check (transaction_type in ('coin_purchase', 'transfer', 'withdrawal')),
  reference_id uuid not null,
  fee_amount numeric(14,2) not null check (fee_amount >= 0),
  fee_unit text not null check (fee_unit in ('USD', 'KES', 'BC')),
  created_at timestamptz not null default now(),
  unique (transaction_type, reference_id)
);

create index if not exists wallet_fees_user_created_idx
  on public.wallet_transaction_fees(user_id, created_at desc);

-- Safe additions for earlier installations.
alter table public.wallet_payment_orders
  add column if not exists base_cash_amount numeric(14,2) not null default 0;
alter table public.wallet_payment_orders
  add column if not exists fee_cash_amount numeric(14,2) not null default 0;
alter table public.wallet_transfers
  add column if not exists fee_coins bigint not null default 0;
alter table public.wallet_withdrawal_requests
  add column if not exists gross_cash_amount numeric(14,2) not null default 0;
alter table public.wallet_withdrawal_requests
  add column if not exists fee_cash_amount numeric(14,2) not null default 0;

-- Backfill legacy rows without rewriting their historical charged amounts.
update public.wallet_payment_orders
set base_cash_amount = cash_amount, fee_cash_amount = 0
where base_cash_amount = 0 and fee_cash_amount = 0;

update public.wallet_withdrawal_requests
set gross_cash_amount = payout_amount, fee_cash_amount = 0
where gross_cash_amount = 0 and fee_cash_amount = 0;

-- ---------------------------------------------------------------------------
-- 5. RLS and table privileges
-- ---------------------------------------------------------------------------
alter table public.wallet_payment_orders enable row level security;
alter table public.wallet_transfers enable row level security;
alter table public.wallet_withdrawal_requests enable row level security;
alter table public.wallet_transaction_fees enable row level security;

revoke all on public.wallet_payment_orders,
  public.wallet_transfers,
  public.wallet_withdrawal_requests,
  public.wallet_transaction_fees
from public, anon;

grant select on public.wallet_payment_orders,
  public.wallet_transfers,
  public.wallet_withdrawal_requests,
  public.wallet_transaction_fees
to authenticated;

-- Only trusted Edge Functions may create or update payment orders.
grant select, insert, update on public.wallet_payment_orders to service_role;
grant select, insert, update on public.wallet_transfers to service_role;
grant select, insert, update on public.wallet_withdrawal_requests to service_role;
grant select, insert on public.wallet_transaction_fees to service_role;

drop policy if exists wallet_orders_read_own on public.wallet_payment_orders;
create policy wallet_orders_read_own
on public.wallet_payment_orders for select to authenticated
using (user_id = (select auth.uid()) or public.buddy_is_owner());

drop policy if exists wallet_transfers_read_participant on public.wallet_transfers;
create policy wallet_transfers_read_participant
on public.wallet_transfers for select to authenticated
using (
  sender_id = (select auth.uid())
  or recipient_id = (select auth.uid())
  or public.buddy_is_owner()
);

drop policy if exists wallet_withdrawals_read_own on public.wallet_withdrawal_requests;
create policy wallet_withdrawals_read_own
on public.wallet_withdrawal_requests for select to authenticated
using (user_id = (select auth.uid()) or public.buddy_is_owner());

drop policy if exists wallet_fees_read_own on public.wallet_transaction_fees;
create policy wallet_fees_read_own
on public.wallet_transaction_fees for select to authenticated
using (user_id = (select auth.uid()) or public.buddy_is_owner());

-- ---------------------------------------------------------------------------
-- 6. Atomic member-to-member transfer
-- ---------------------------------------------------------------------------
create or replace function public.buddy_wallet_transfer(
  p_recipient_id uuid,
  p_coins bigint,
  p_note text default '',
  p_idempotency_key uuid default gen_random_uuid()
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sender uuid := auth.uid();
  v_transfer_id uuid;
  v_balance bigint;
  v_fee bigint;
  v_total bigint;
begin
  if v_sender is null then
    raise exception 'Sign in required' using errcode = '28000';
  end if;

  if p_recipient_id is null or p_recipient_id = v_sender then
    raise exception 'Choose another Buddy member' using errcode = '22023';
  end if;

  if p_coins is null or p_coins < 1 or p_coins > 1000000 then
    raise exception 'Invalid coin amount' using errcode = '22023';
  end if;

  if p_idempotency_key is null then
    raise exception 'A transaction idempotency key is required' using errcode = '22023';
  end if;

  if not exists (select 1 from auth.users u where u.id = p_recipient_id) then
    raise exception 'Recipient account not found' using errcode = 'P0002';
  end if;

  v_fee := ceil(p_coins::numeric * 0.10)::bigint;
  v_total := p_coins + v_fee;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_sender::text, 0)
  );

  select wt.id
  into v_transfer_id
  from public.wallet_transfers wt
  where wt.sender_id = v_sender
    and wt.idempotency_key = p_idempotency_key;

  if v_transfer_id is not null then
    return v_transfer_id;
  end if;

  select coalesce(sum(l.amount), 0)::bigint
  into v_balance
  from public.buddy_coin_ledger l
  where l.user_id = v_sender;

  if v_balance < v_total then
    raise exception 'Insufficient Buddy Coins: transfer plus 10%% fee required'
      using errcode = '22003';
  end if;

  insert into public.wallet_transfers (
    sender_id, recipient_id, coins, fee_coins, note, idempotency_key
  )
  values (
    v_sender, p_recipient_id, p_coins, v_fee,
    coalesce(left(trim(p_note), 160), ''),
    p_idempotency_key
  )
  returning id into v_transfer_id;

  insert into public.buddy_coin_ledger (user_id, amount, entry_type, reference_id)
  values
    (v_sender, -p_coins, 'transfer_out', v_transfer_id),
    (v_sender, -v_fee, 'transaction_fee', v_transfer_id),
    (p_recipient_id, p_coins, 'transfer_in', v_transfer_id);

  insert into public.wallet_transaction_fees (
    user_id, transaction_type, reference_id, fee_amount, fee_unit
  )
  values (v_sender, 'transfer', v_transfer_id, v_fee, 'BC');

  return v_transfer_id;
end;
$$;

revoke all on function public.buddy_wallet_transfer(uuid, bigint, text, uuid)
from public, anon;
grant execute on function public.buddy_wallet_transfer(uuid, bigint, text, uuid)
to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Transfer using a Buddy username (never expose email addresses)
-- Assumes profiles.id is the auth.users id and profiles.username is unique.
-- ---------------------------------------------------------------------------
create or replace function public.buddy_wallet_transfer_to_username(
  p_username text,
  p_coins bigint,
  p_note text default '',
  p_idempotency_key uuid default gen_random_uuid()
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipient uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in required' using errcode = '28000';
  end if;

  if p_username is null
     or length(trim(p_username)) < 3
     or length(trim(p_username)) > 30 then
    raise exception 'Enter a valid Buddy username' using errcode = '22023';
  end if;

  select p.id
  into v_recipient
  from public.profiles p
  where lower(p.username) = lower(trim(p_username))
  limit 1;

  if v_recipient is null then
    raise exception 'Buddy username not found' using errcode = 'P0002';
  end if;

  return public.buddy_wallet_transfer(
    v_recipient, p_coins, p_note, p_idempotency_key
  );
end;
$$;

revoke all on function public.buddy_wallet_transfer_to_username(text, bigint, text, uuid)
from public, anon;
grant execute on function public.buddy_wallet_transfer_to_username(text, bigint, text, uuid)
to authenticated;

-- ---------------------------------------------------------------------------
-- 8. Credit a completed purchase
-- Only a trusted Edge Function may call this after verifying the provider.
-- The provider callback must be verified before this function is invoked.
-- ---------------------------------------------------------------------------
create unique index if not exists buddy_coin_ledger_one_purchase_idx
  on public.buddy_coin_ledger(reference_id)
  where entry_type = 'coin_purchase' and reference_id is not null;

create or replace function public.buddy_wallet_credit_payment(
  p_order_id uuid,
  p_provider_reference text,
  p_payload jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.wallet_payment_orders%rowtype;
begin
  if p_order_id is null then
    raise exception 'Payment order id is required' using errcode = '22023';
  end if;

  select *
  into v_order
  from public.wallet_payment_orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Payment order not found' using errcode = 'P0002';
  end if;

  if v_order.status = 'paid' then
    return false;
  end if;

  if v_order.status <> 'pending' then
    raise exception 'Payment order is not pending' using errcode = '55000';
  end if;

  insert into public.buddy_coin_ledger (user_id, amount, entry_type, reference_id)
  values (v_order.user_id, v_order.coins, 'coin_purchase', v_order.id)
  on conflict do nothing;

  insert into public.wallet_transaction_fees (
    user_id, transaction_type, reference_id, fee_amount, fee_unit
  )
  values (
    v_order.user_id, 'coin_purchase', v_order.id,
    v_order.fee_cash_amount, v_order.currency
  )
  on conflict (transaction_type, reference_id) do nothing;

  update public.wallet_payment_orders
  set status = 'paid',
      provider_reference = left(p_provider_reference, 180),
      provider_payload = coalesce(p_payload, '{}'::jsonb),
      paid_at = now(),
      updated_at = now()
  where id = v_order.id;

  return true;
end;
$$;

revoke all on function public.buddy_wallet_credit_payment(uuid, text, jsonb)
from public, anon, authenticated;
grant execute on function public.buddy_wallet_credit_payment(uuid, text, jsonb)
to service_role;

-- ---------------------------------------------------------------------------
-- 9. Create withdrawal request and hold coins
-- Edge Function supplies gross cash amount and fee after applying its
-- configured exchange rate. This function independently enforces 10%.
-- ---------------------------------------------------------------------------
create or replace function public.buddy_wallet_request_withdrawal(
  p_user_id uuid,
  p_coins bigint,
  p_method text,
  p_destination text,
  p_currency text,
  p_cash_amount numeric,
  p_fee_cash_amount numeric
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_balance bigint;
  v_expected_fee numeric(14,2);
begin
  if p_user_id is null
     or p_coins is null
     or p_coins < 1
     or p_coins > 1000000 then
    raise exception 'Invalid withdrawal amount' using errcode = '22023';
  end if;

  if p_method is null
     or p_currency is null
     or p_method not in ('mpesa', 'paypal')
     or p_currency not in ('KES', 'USD') then
    raise exception 'Unsupported payout method or currency' using errcode = '22023';
  end if;

  if length(trim(coalesce(p_destination, ''))) < 5
     or length(p_destination) > 180
     or p_cash_amount is null
     or p_cash_amount <= 0
     or p_fee_cash_amount is null then
    raise exception 'Invalid payout details' using errcode = '22023';
  end if;

  v_expected_fee := round(p_cash_amount * 0.10, 2);

  if p_fee_cash_amount <> v_expected_fee
     or p_cash_amount - p_fee_cash_amount <= 0 then
    raise exception 'Withdrawal fee must equal 10%% of the gross payout'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text, 0)
  );

  select coalesce(sum(l.amount), 0)::bigint
  into v_balance
  from public.buddy_coin_ledger l
  where l.user_id = p_user_id;

  if v_balance < p_coins then
    raise exception 'Insufficient Buddy Coins' using errcode = '22003';
  end if;

  insert into public.wallet_withdrawal_requests (
    user_id, coins, payout_method, payout_destination, payout_currency,
    payout_amount, gross_cash_amount, fee_cash_amount
  )
  values (
    p_user_id, p_coins, p_method, left(trim(p_destination), 180), p_currency,
    p_cash_amount - p_fee_cash_amount, p_cash_amount, p_fee_cash_amount
  )
  returning id into v_id;

  insert into public.wallet_transaction_fees (
    user_id, transaction_type, reference_id, fee_amount, fee_unit
  )
  values (p_user_id, 'withdrawal', v_id, p_fee_cash_amount, p_currency);

  insert into public.buddy_coin_ledger (user_id, amount, entry_type, reference_id)
  values (p_user_id, -p_coins, 'withdrawal_hold', v_id);

  return v_id;
end;
$$;

revoke all on function public.buddy_wallet_request_withdrawal(
  uuid, bigint, text, text, text, numeric, numeric
) from public, anon, authenticated;
grant execute on function public.buddy_wallet_request_withdrawal(
  uuid, bigint, text, text, text, numeric, numeric
) to service_role;

-- Remove the obsolete six-argument overload, if it exists.
drop function if exists public.buddy_wallet_request_withdrawal(
  uuid, bigint, text, text, text, numeric
);

-- ---------------------------------------------------------------------------
-- 10. Owner-only withdrawal status resolution
-- Rejected withdrawals refund the held coins once.
-- ---------------------------------------------------------------------------
create unique index if not exists buddy_coin_ledger_one_withdrawal_refund_idx
  on public.buddy_coin_ledger(reference_id)
  where entry_type = 'withdrawal_refund' and reference_id is not null;

create or replace function public.buddy_wallet_resolve_withdrawal(
  p_withdrawal_id uuid,
  p_status text,
  p_provider_reference text default null,
  p_admin_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.wallet_withdrawal_requests%rowtype;
begin
  if auth.uid() is null or not public.buddy_is_owner() then
    raise exception 'Only the Buddy Owner may approve or settle wallet withdrawals'
      using errcode = '42501';
  end if;

  if p_withdrawal_id is null
     or p_status is null
     or p_status not in ('approved', 'processing', 'paid', 'rejected') then
    raise exception 'Invalid withdrawal status' using errcode = '22023';
  end if;

  select *
  into v
  from public.wallet_withdrawal_requests
  where id = p_withdrawal_id
  for update;

  if not found then
    raise exception 'Withdrawal not found' using errcode = 'P0002';
  end if;

  if v.status in ('paid', 'rejected') then
    raise exception 'Withdrawal already finalised' using errcode = '55000';
  end if;

  if p_status = 'rejected' then
    insert into public.buddy_coin_ledger (user_id, amount, entry_type, reference_id)
    values (v.user_id, v.coins, 'withdrawal_refund', v.id)
    on conflict do nothing;
  end if;

  update public.wallet_withdrawal_requests
  set status = p_status,
      provider_reference = coalesce(left(p_provider_reference, 180), provider_reference),
      admin_note = coalesce(left(p_admin_note, 500), admin_note),
      reviewed_by = auth.uid(),
      updated_at = now(),
      settled_at = case
        when p_status in ('paid', 'rejected') then now()
        else settled_at
      end
  where id = p_withdrawal_id;
end;
$$;

revoke all on function public.buddy_wallet_resolve_withdrawal(uuid, text, text, text)
from public, anon;
grant execute on function public.buddy_wallet_resolve_withdrawal(uuid, text, text, text)
to authenticated;

-- ---------------------------------------------------------------------------
-- 11. Documentation
-- ---------------------------------------------------------------------------
comment on table public.wallet_payment_orders is
  'Server-created M-Pesa and PayPal payment intents. Total charge includes a 10% fee. Only verified provider callbacks/captures credit coins.';

comment on table public.wallet_transaction_fees is
  'Auditable 10% Buddy Wallet fees. Purchases and withdrawals use cash currency; transfers use BC.';

comment on table public.wallet_withdrawal_requests is
  'Cash-out requests. Coins are held until the Buddy Owner marks the request paid or rejected.';

commit;
