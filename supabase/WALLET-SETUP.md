# Buddy Wallet payment setup (M-Pesa + PayPal)

Pricing and fee rules:

- **100 Buddy Coins (BC) = US$1.00** (US$0.01 per BC).
- **10% transaction fee on every wallet transaction:** purchases add 10% to the cash price; transfers charge the sender an additional 10% in BC, rounded up to the next whole BC; withdrawals deduct 10% from the gross cash value, so the member receives 90%.
- The fee is calculated server-side and recorded in `wallet_transaction_fees`. The browser estimates are informational only.

This implementation provides:

- M-Pesa Daraja STK Push to buy Buddy Coins.
- PayPal Orders v2 checkout and server-side capture to buy Buddy Coins.
- Atomic member-to-member Buddy Coin transfers with a 10% sender fee.
- M-Pesa/PayPal cash-out requests that reserve coins and enter an Owner/Admin review queue.
- A protected admin page to approve, process, mark paid after the provider confirms payout, or reject/refund a withdrawal.

**Cash-out provider payouts are deliberately manual in this version.** The code does not yet call Safaricom B2C or PayPal Payouts automatically. Admins must send the payout through the approved provider business portal and only then mark the request paid. This avoids pretending a payout succeeded when it has not. Do not use the UI's “Mark paid” action before confirming the provider transaction.

## 1. Database migration

Apply `database/wallet-payments.sql` in Supabase SQL Editor only after `schema.sql` and `admin-permissions.sql` have succeeded. It adds payment orders, transfers, withdrawal requests, guarded functions and RLS. Do not remove the existing RLS on `buddy_coin_ledger` or grant browser users direct ledger writes.

After running it, execute:

```sql
NOTIFY pgrst, 'reload schema';
```

## 2. Provider accounts and credentials

Create a Safaricom Daraja app and a PayPal REST app. Start with their sandbox/test environments. Configure the following Supabase Edge Function secrets using `supabase secrets set` (never put them in `js/`, HTML, Git, or a public config file):

```text
SUPABASE_URL
SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
BUDDY_ALLOWED_ORIGIN
BUDDY_PUBLIC_SITE_URL
BUDDY_KES_PER_COIN
BUDDY_USD_PER_COIN
BUDDY_MIN_WITHDRAWAL_COINS

MPESA_ENV=sandbox
MPESA_CONSUMER_KEY
MPESA_CONSUMER_SECRET
MPESA_SHORTCODE
MPESA_PASSKEY
MPESA_CALLBACK_TOKEN
MPESA_CALLBACK_URL
MPESA_TRANSACTION_TYPE=CustomerPayBillOnline

PAYPAL_ENV=sandbox
PAYPAL_CLIENT_ID
PAYPAL_CLIENT_SECRET
```

`BUDDY_ALLOWED_ORIGIN` should be the exact website origin, e.g. `https://buddy.example.com` (or `http://127.0.0.1:8158` while testing locally). `BUDDY_PUBLIC_SITE_URL` is the website base URL with no trailing slash.

Set `BUDDY_USD_PER_COIN=0.01` (100 BC = US$1). Set `BUDDY_KES_PER_COIN` to the current KES equivalent of US$0.01 (for example, if your chosen USD/KES reference rate is 130, set `BUDDY_KES_PER_COIN=1.30`). Update the KES rate when your adopted exchange rate changes. A 10% fee is added to purchase cash totals, charged in BC on transfers (rounded up), and deducted from gross withdrawal value. A cash-out minimum defaults to 100 coins if `BUDDY_MIN_WITHDRAWAL_COINS` is omitted.

Generate a long random callback token (at least 32 random bytes). Set `MPESA_CALLBACK_URL` to:

```text
https://YOUR_PROJECT_REF.supabase.co/functions/v1/mpesa-callback?token=YOUR_LONG_RANDOM_CALLBACK_TOKEN
```

The Safaricom callback endpoint has JWT verification disabled because Safaricom cannot supply a Supabase JWT. It checks the secret callback token and matches the exact pending CheckoutRequestID before it can credit coins. Keep the token private and rotate it if exposed.

## 3. Deploy Edge Functions

Install and authenticate the Supabase CLI, link the correct project, set the secrets above, then deploy:

```bash
supabase functions deploy wallet-mpesa-stk
supabase functions deploy mpesa-callback --no-verify-jwt
supabase functions deploy paypal-create-order
supabase functions deploy paypal-capture-order
supabase functions deploy wallet-withdrawal-request
```

The project includes `supabase/config.toml` with `verify_jwt = false` for `mpesa-callback`. All other functions require a signed-in session and independently validate the user token. Do not disable JWT verification for the other functions.

## 4. Test in sandbox first

1. Use the Daraja sandbox test shortcode, passkey, consumer key and secret.
2. Use Safaricom's sandbox test phone and payment simulator; confirm a successful callback appears in Edge Function logs and the `wallet_payment_orders` row changes to `paid` exactly once.
3. Use PayPal sandbox buyer and merchant accounts. Confirm the browser redirects to PayPal, returns to Buddy, the server captures the order, checks the USD amount/currency/status, and credits once.
4. Test failed, cancelled, duplicate and delayed callbacks; insufficient-balance transfers; self-transfers; invalid recipients; and withdrawal rejection/refund.
5. Check that a member can read only their own ledger, orders, transfers, fee records and withdrawal requests. Confirm moderators/reviewers cannot access the Owner/Admin withdrawal queue.
6. Reconcile the Buddy ledger against provider statements before enabling real money.

## 5. How the wallet works

- A payment order is created server-side before a provider checkout is started.
- M-Pesa callback / PayPal capture is matched to that order and checked against the expected amount and currency.
- `buddy_wallet_credit_payment` locks the order and credits the coin ledger only once. The browser cannot mark a payment successful or write to the ledger.
- Transfers are performed in one database transaction. Sender pays the requested amount plus a 10% fee (rounded up to whole BC); recipient receives the requested amount. Both the transfer and fee are recorded.
- Withdrawal requests reserve (debit) coins immediately. The payout is 90% of the gross cash value; the 10% fee is recorded. Rejected requests refund the reserved coins. The Owner reviews the request at `/admin/wallet-withdrawals.html`; Admin, Moderator and Reviewer roles cannot approve or settle payouts.
- The wallet balance is the sum of the signed ledger entries, not a client-editable balance field.

## 6. Fee examples

- Buying 100 BC: base US$1.00 + US$0.10 fee = US$1.10 charged (or KES equivalent plus 10%).
- Sending 100 BC: sender is debited 110 BC; recipient receives 100 BC. The 10 BC fee is rounded up to a whole BC.
- Withdrawing 100 BC: gross value US$1.00, fee US$0.10, net payout US$0.90 (or KES equivalent).

## 7. Production and compliance checklist

Before accepting live payments or promising cash redemption, obtain appropriate legal/accounting advice for Kenya and the countries served. Confirm applicable Central Bank of Kenya/payment-service, consumer-protection, tax, AML/KYC, data-protection and provider requirements. Publish clear coin pricing, expiry/refund rules, payout fees, minimums, exchange rates, dispute handling and eligibility terms. Consider account verification, transaction limits, velocity controls, fraud monitoring, provider webhook reconciliation, payout approvals, audit alerts and customer support. Use TLS, rotate secrets, restrict the allowed web origin, and never log full payment credentials or PINs.

This is an integration baseline, not a certification that the platform is licensed or production-audited. The cash-out sending leg (Safaricom B2C / PayPal Payouts) and automated provider reconciliation remain future work.
