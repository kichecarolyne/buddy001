# Supabase database setup — read before running SQL

Your Buddy project already has a `public.posts` table according to the previous setup. Do NOT blindly recreate or replace it.

1. In Supabase Table Editor, inspect existing tables and columns.
2. Keep the existing `posts` table and its existing RLS policies.
3. Run `schema.sql` only after checking for table-name conflicts. It uses `CREATE TABLE IF NOT EXISTS`, but that does not reconcile mismatched existing columns. It also adds owner memberships for existing communities.
4. Run `policies.sql` only after reviewing the policies and ensuring your existing auth model matches. Community discovery and membership controls use the `buddy_can_view_community` helper defined in `schema.sql`.
5. Storage bucket and policy setup is outlined in `storage.sql`.
6. Payment confirmations, wallet ledger operations, admin approvals and M-Pesa callbacks must be implemented in trusted Edge Functions/server code. Do not put secrets in browser JS.

The SQL is a starter schema, not a complete audited production financial system.

## Community and challenge forms
Community discovery, membership, details, member rosters and owner settings use the tables in `schema.sql`. The community, discussion, poll, and challenge flows also use these tables. Apply and review `policies.sql` after `schema.sql` before using them. Poll creation calls the RLS-governed `create_community_poll` function in `functions.sql`; apply that function before enabling poll creation.

Run `challenge-submission-storage.sql` in Supabase SQL Editor to create (or repair) the private `buddy-challenge-submissions` Storage bucket, set its upload limit to 50 MB, allow the supported image/video MIME types, and install owner-folder upload/view/delete policies. This is required before the challenge submission form can upload media. Challenge submissions remain private and pending review; do not make this bucket public.

Challenges can be discovered, joined, and submitted to by logged-in members. After `schema.sql` has created `challenges` and `challenge_submissions`, run `challenges.sql` to create the enrollment table and its access policies; it also adds the proposed reward column and requests a PostgREST schema-cache reload. The `challenge_participants` table tracks enrollment. Challenge cards and participation screens show the configured Buddy-coin reward; member-created drafts can only suggest an amount, which remains pending review. Members can see their own submission status; only approved entries with explicit public-sharing consent appear on the leaderboard. Review and coin awards must be performed by a trusted admin/backend workflow; the browser never approves submissions or credits rewards. When applying this to an existing database, inspect the current challenge tables and policies first because `CREATE TABLE IF NOT EXISTS` does not reconcile existing columns or remove older permissive policies.

Challenge creators can edit or delete only their own drafts from **My Challenges**. Reapply the challenge section of `policies.sql` to Supabase to enable the corresponding owner-only update and delete policies; drafts cannot be published or assigned approved rewards by their creators.

## Notifications
After applying `schema.sql`, `member_profiles.sql`, and `phase2.sql`, run `notifications.sql`. It creates a recipient-private notification table and triggers for follow requests/follows, post likes, post comments, and accepted follow requests. The page supports all/unread filtering, accepting follow requests, marking one or all as read, and removing notifications. The navigation badge refreshes when a page loads.

## Member profiles and followers
Run `member_profiles.sql` in Supabase SQL Editor to add member profiles, usernames, profile privacy, follower relationships, automatic profile creation on signup, and the `buddy-profiles` image bucket. This migration is separate from the starter schema. Review existing RLS policies before applying it. Existing users are not automatically backfilled by the auth trigger; after migration, create their `profiles` rows from the Supabase Auth user list or use a trusted one-time migration. A username must be unique and 3–30 characters (letters, numbers, underscores).

## Direct messages
After `member_profiles.sql` creates `profiles` and `follows`, run `messages.sql` in Supabase SQL Editor. The inbox groups private one-to-one conversations, the chat page sends and receives messages and marks incoming messages as read, and new conversations can be started with active (accepted) connections. Members can edit their own sent messages and delete them for everyone; deleted messages remain as a placeholder. RLS restricts messages to their sender and recipient and only permits sending to an active connection. The browser polls for new messages; realtime setup is not required.


### Direct challenge publishing
Run `challenges-direct-publish.sql` to let authenticated members publish active challenges immediately and create their matching homepage feed post. Challenge creation no longer uses a draft/review queue. At least one hashtag is required in the challenge form. Proposed coin rewards remain informational; actual wallet credits are not issued by the browser and still require a trusted admin/backend workflow. Challenge entry review and reward verification remain separate from challenge-post publishing.


Challenge publishing requires a proposed reward value, which may be 0 or any positive whole number of Buddy coins. The proposal is informational; payouts are not automatic and remain subject to secure admin approval. The publish flow redirects to the homepage immediately after the challenge and feed post are saved.

### Comment editing and deletion
Run `comment-management.sql` after `schema.sql` and `phase2.sql`. Members can edit or delete only their own comments on homepage posts, challenge discussion threads, and community discussion contributions. The database policies enforce ownership even if someone bypasses the interface. Community contribution comments use the existing `discussion_comments` table.


## Admin roles and protected admin pages
Run `admin-roles.sql` in Supabase SQL Editor as the project owner. In Authentication → Users, copy the UUID for the trusted platform-owner account. Replace the placeholder UUID in the final bootstrap INSERT in that file, uncomment it, and run it. Do not grant owner/admin access based only on an email address or browser-side setting.

Supported roles: `owner` (full authority), `admin` (platform operations), `moderator` (community safety), and `reviewer` (challenge review). Add staff by inserting their Auth user UUID into `public.user_roles` from the SQL Editor. The browser has no role-write permission. All `/admin/` pages now call the database role-check functions and deny access if the account has no staff role. This is a page gate; each sensitive data operation must ALSO have matching RLS policies or trusted Edge Function authorization. Do not treat the page gate alone as protection for reward credits, wallet changes, or moderation writes.

## Buddy Admin Dashboard role management

After applying `admin-roles.sql`, run `admin-dashboard-functions.sql` in the Supabase SQL Editor as the project owner. This creates owner-checked RPC functions used by `/admin/dashboard.html` to list staff roles, assign `admin`/`moderator`/`reviewer`, and remove non-owner staff roles. The browser has no direct INSERT/UPDATE/DELETE grant on `user_roles`; authorization is enforced again inside each `SECURITY DEFINER` function. The configured Owner account cannot be changed or removed through staff management.

Run `admin-permissions.sql` below to assign the configured owner UUID, then run `admin-staff-management.sql`. Sign in with the Owner account and visit `/admin/dashboard.html`; search registered members by name, username, email, or Auth UUID to appoint staff. The Owner-only RPCs also return the staff roster with appointment dates and assigning staff identity. Role changes are recorded by the `user_roles` audit trigger installed by `admin-permissions.sql`.

`admin-staff-management.sql` is additive and must be run after `admin-dashboard-functions.sql` and `admin-permissions.sql`. It adds the Owner-only member-search and expanded-roster RPCs, refreshes appointment dates on role changes, and hardens assignment/removal RPCs so the configured Owner cannot be downgraded or removed. Do not expose these RPCs to `anon` or grant browser clients direct writes to `user_roles`.

### Member enforcement and content moderation

After applying `admin-permissions.sql`, run `member-management.sql`. It adds Owner/Admin member search and profile lookup, append-only suspension/restore/ban history, server-checked enforcement RPCs, and RLS write fences for suspended or banned accounts. Admins may suspend and restore; only the Owner may ban or unban. Supabase Auth remains the sign-in provider; enforcement blocks data mutations rather than deleting or disabling Auth users.

Then run `content-moderation.sql`. It adds report records for feed posts (including photos/videos), post comments, challenge comments, community discussions and discussion comments; role-checked report/review RPCs; reversible hidden-content state; and moderation history. Members submit reports from content in the Buddy interface. Moderators can review, resolve and escalate; Admins and the Owner can also dismiss. Hiding filters content from public/member reads without deleting the post or comment. Do not grant direct client writes to report or moderation-history tables.

Run `challenge-review-system.sql` after `admin-permissions.sql` and `member-management.sql`. **This is a separate Supabase migration and must actually be executed in the Supabase SQL Editor**; including the file in the ZIP does not install its functions in your hosted database. The reviewer dashboard calls `public.buddy_review_pending_submissions(integer)` and `public.buddy_review_submission_history(integer)`. If the dashboard reports either function missing from the schema cache, open Supabase → SQL Editor, paste and run the complete contents of `database/challenge-review-system.sql`, wait for success, then reload the dashboard. Do not run this before its prerequisites. To verify installation, run:

```sql
select
  to_regprocedure('public.buddy_review_pending_submissions(integer)') as pending_queue_rpc,
  to_regprocedure('public.buddy_review_submission_history(integer)') as review_history_rpc;
```

Both columns should return their respective function signatures, not `NULL`. The migration sends `NOTIFY pgrst, 'reload schema'`; if the functions exist but the dashboard still reports a schema-cache error, wait briefly and refresh the page (or restart/reload the API schema cache from the Supabase dashboard). It extends the reviewer queue with challenge descriptions/requirements, adds reviewer-only decision and suspicious-flag histories, requires reasons for rejections/resubmission requests, and records the reviewer ID, submission ID, decision, reason, and timestamp. Review RPCs lock pending rows, prevent self-review, and reject duplicate decisions; the owner-only reward RPC and unique ledger index prevent duplicate challenge payouts.

Run these migrations in Supabase SQL Editor as the project owner, in this order after the existing schema and admin setup:

1. `admin-roles.sql`
2. `admin-dashboard-functions.sql`
3. `admin-permissions.sql`
4. `admin-staff-management.sql`
5. `member-management.sql`
6. `challenge-review-system.sql`
7. `content-moderation.sql`

Review the live schema and policies first; these migrations preserve existing records and add columns/tables/policies but do not reconcile unknown local schema differences.

### Granular database permissions for administration

After the schema, profile, feed-interaction, comment, challenge-storage, and admin-role migrations above have been reviewed and applied, run `admin-permissions.sql` in the Supabase SQL Editor as the project owner. It adds role-specific authorization helpers and RLS policies, protects private challenge submissions and wallet records, adds owner-only challenge reward and admin challenge-status RPCs, and records staff mutations in an owner-readable audit log.

The migration verifies that the configured owner UUID exists in `auth.users` and assigns it the `owner` role. It stops without changing owner assignments if a different owner is already present. Resolve any existing owner rows before rerunning it. The migration keeps browser writes to `user_roles` and `buddy_coin_ledger` disabled; role changes and challenge rewards must use the guarded RPCs.

The initial admin-permissions migration does not create reports; `content-moderation.sql` adds that feature as a separate migration. Review the live Supabase catalog and policies before applying migrations to an existing project, especially if it contains additional columns or policies not represented in this repository.


### Member blocking, follow requests, and account settings

Run `member-blocking.sql` after `member_profiles.sql` and `messages.sql`. It creates the private `user_blocks` table and enforces blocking in database policies: either member blocking the other prevents new follows and messages and hides their existing message history from both sides. Members can manage their own block list from **Friends → Blocked Members** and block/unblock from another member's profile. The SQL migration is the security boundary; the UI alone is not sufficient.

The **Follow Requests** page supports incoming request approval/decline and outgoing request cancellation. **Suggested Members** shows profiles not already connected to the signed-in member. **Account Settings** updates the signed-in user's email and password through Supabase Auth; email confirmation behavior depends on the project's Supabase Auth settings.

## Community announcements and pinned discussions

Apply `community-announcements-pinning.sql` after `schema.sql` and `policies.sql`.
It adds community announcements, a pinned flag for discussions, and two protected
RPCs. Community owners, admins and moderators can publish announcements and pin
or unpin discussions in their community. Buddy owner/admin/moderator staff can
also perform these actions. Members can read announcements only where they can
already view the community. The browser never receives direct write permission
for announcement records or the pinned flag.

Community pages:
- `/communities/announcements.html` lists announcements and shows a publish form
  only to eligible community staff.
- `/communities/pinned-discussions.html` lists highlighted discussions.
- `/communities/discussion-search.html` searches discussion titles and bodies.

After applying the migration, test with two accounts: a community moderator and
an ordinary member. Confirm the moderator can publish and pin, the member can
read but cannot publish or pin, and a user without access to a private community
cannot see its announcements or discussions.


### Buddy Wallet payments and transfers

The wallet payment baseline is implemented in `database/wallet-payments.sql` and the Supabase Edge Functions under `supabase/functions/`. Apply the wallet migration after `schema.sql` and `admin-permissions.sql`, then follow `supabase/WALLET-SETUP.md` to configure Daraja and PayPal sandbox credentials, configure exchange rates, and deploy the functions. The wallet page now provides M-Pesa STK purchase, PayPal checkout, member-to-member coin transfers, and withdrawal requests. The Owner-only withdrawal queue is at `/admin/wallet-withdrawals.html`.

The browser cannot write to the coin ledger. Payment orders are credited only after server-side provider confirmation, transfers use an atomic database function, and withdrawal requests reserve coins until they are paid or rejected/refunded. M-Pesa callbacks require a long random callback URL token. Never expose the Supabase service-role key, Daraja secrets, PayPal secret, or callback token in frontend code.

**Important limitation:** withdrawal requests are recorded and reviewed in Buddy, but the actual M-Pesa B2C or PayPal Payouts sending leg is manual in this baseline. Admins must send the payout through the provider's approved business portal and only then mark it paid. Automated B2C/PayPal Payouts, automated reconciliation, production fraud controls and legal/provider approval are not included. See `supabase/WALLET-SETUP.md` before testing or enabling real money. Challenge reward credits remain owner-authorized and are issued through the guarded database RPC only after a submission is approved.

## Popularity-based challenge voting and winner rewards

Run `challenge-popularity-voting.sql` after `schema.sql`, `member_profiles.sql`, `admin-permissions.sql`, `member-management.sql`, `challenge-submission-storage.sql`, `challenge-review-system.sql`, and the wallet ledger setup. The migration adds one-vote-per-member-per-challenge voting, a public approved-entry gallery RPC, a seven-day voting window that starts when the challenge submission end date is reached, an immutable winner record, and an owner-only winner-finalization RPC.

The challenge submission form now includes an explicit public-gallery consent checkbox. Only approved entries with `publish_consent=true` and `visibility='public'` appear in the voting gallery. Entries without consent remain private and cannot be voted on. Voting requires an active account with a confirmed email address or phone number; members cannot vote for their own entry. A member may change their one vote for a challenge until voting closes. Vote identities are not exposed to the browser; the gallery RPC returns aggregate counts and the current member's own vote state only.

The voting period opens at the challenge `ends_at` timestamp and closes seven days later. Therefore, new popularity-based challenges must have a closing date. The leaderboard is ranked by unique eligible votes. If two entries tie, the earliest approved public submission wins. After the seven-day window, the Buddy Owner uses **Finalize winner and award Buddy Coins** in the voting gallery. The function records the winner and credits the challenge's `reward_coins`, falling back to `proposed_reward_coins` if `reward_coins` is zero. A zero-reward challenge can announce a winner without crediting coins. The finalization is idempotent; it cannot pay twice. The legacy per-submission reward RPC is revoked for authenticated clients so a non-winning entry cannot be paid through that older route.

After winner finalization, the member's reward appears in the existing Buddy Coin ledger/wallet. Members can then use the existing wallet withdrawal request flow. This migration does not activate automated Safaricom B2C or PayPal Payouts; withdrawal approval and actual provider settlement must follow the configured wallet withdrawal workflow and provider confirmation controls.

To apply, paste the complete `database/challenge-popularity-voting.sql` file into Supabase SQL Editor and run it as the project owner. Then reload the API schema cache if the new RPCs are not immediately visible. Confirm installation with:

```sql
select
  to_regprocedure('public.buddy_cast_challenge_vote(uuid)') as cast_vote,
  to_regprocedure('public.buddy_challenge_voting_gallery(uuid)') as voting_gallery,
  to_regprocedure('public.buddy_owner_finalize_challenge_winner(uuid)') as finalize_winner;
```

All three results should be function signatures, not `NULL`.


## Universal 100-vote challenge qualification rule

After `challenge-popularity-voting.sql` and `challenge-reward-escrow.sql`, run `challenge-vote-threshold.sql`. Every entry needs at least **100 valid votes** to qualify for a prize, regardless of the advertised reward. The standard voting window is seven days after the challenge submission deadline. If no eligible public entry has reached 100 valid votes at that point, the gallery and voting RPCs automatically keep voting open for one final 48-hour extension. Voting closes at the end of that extension. If no entry reaches 100 valid votes, the challenge is inconclusive: the Owner cannot award a winner and may refund the full funded escrow to the creator. If at least one entry qualifies, the highest valid vote count wins; ties retain the existing deterministic rule of earliest approved public submission.

The voting gallery displays the effective closing time and whether the 48-hour extension is active. The Owner sees either the winner-finalization action (when the threshold is met) or the escrow-refund action (when it is not). Both actions are checked again by SQL; hiding a button is not an authorization boundary. Verify the updated RPCs after applying the migration:

```sql
select to_regprocedure('public.buddy_cast_challenge_vote(uuid)') as cast_vote,
       to_regprocedure('public.buddy_challenge_voting_gallery(uuid)') as voting_gallery,
       to_regprocedure('public.buddy_owner_finalize_challenge_winner(uuid)') as finalize_winner,
       to_regprocedure('public.buddy_owner_refund_challenge_escrow(uuid,text)') as refund_escrow;
```

## Challenge reward funding and escrow

Apply `challenge-reward-escrow.sql` **after** `schema.sql`, `wallet-payments.sql`, `admin-permissions.sql`, `challenge-review-system.sql`, and `challenge-popularity-voting.sql`. Then apply `challenge-vote-threshold.sql` to enforce the universal 100-valid-vote qualification rule and one-time 48-hour extension. This migration changes member challenge creation: authenticated members can no longer insert active challenge rows directly. The create form calls `buddy_create_funded_challenge`, which atomically checks the creator's available Buddy Coin ledger balance, creates the challenge, and reserves the full advertised prize pool. The reservation is a negative `challenge_escrow_fund` ledger entry and a `challenge_reward_escrows` record; it is not another coin purchase and carries no extra 10% purchase fee.

A member-created challenge with a positive prize pool cannot publish unless its entire prize pool is funded. A zero-BC challenge is allowed and still receives an escrow record. On finalization, the owner-only `buddy_owner_finalize_challenge_winner` selects the highest valid vote count using the existing tie-break rule, records the winner, credits the exact escrowed amount to the winner, and marks the escrow released in one transaction. The unique ledger references and row locks prevent double funding/release. The owner-only `buddy_owner_refund_challenge_escrow(challenge_id, reason)` refunds funded coins for a challenge with no submissions, or after the voting period has ended without a winner; it closes the challenge and records the reason. A challenge with a finalized winner cannot be refunded.

The member challenge creation UI now says **Fund prize pool & publish** and explains that the full prize pool is reserved. If the wallet balance is insufficient, the database rejects publication and reports the available and required balances. The creator must purchase or otherwise earn enough Buddy Coins and retry. Do not manually edit escrow rows or the ledger.

This implementation funds member-created challenges from the creator's wallet. Business-sponsored and Buddy-sponsored challenges need separately configured sponsor/treasury wallets and a controlled funding authorization process; they are not enabled by this migration and must not be represented as funded until that infrastructure exists.

Verify after applying:

```sql
select to_regprocedure('public.buddy_create_funded_challenge(text,text,timestamptz,timestamptz,bigint)') as create_funded_challenge,
       to_regprocedure('public.buddy_owner_finalize_challenge_winner(uuid)') as finalize_funded_winner,
       to_regprocedure('public.buddy_owner_refund_challenge_escrow(uuid,text)') as refund_escrow;

select challenge_id, funded_by, amount, status, created_at, settled_at
from public.challenge_reward_escrows
order by created_at desc;
```

Test with a member who has sufficient coins, a member with insufficient coins, a zero-reward challenge, a completed voting period, and a refund case before enabling real-money withdrawals.


### Voting hardening (required final migration)

After `challenge-vote-threshold.sql`, apply `challenge-voting-hardening.sql`. This final migration persists each challenge's voting deadline (`voting_ends_at`) and the one-time extension timestamp (`voting_extended_at`), so a challenge that receives its 100th vote during the 48-hour extension remains open until the full extension deadline. It serializes voting decisions by locking the challenge row, re-checks that the entry is still approved/public after acquiring the lock, and prevents votes after the persisted deadline.

Voting rules implemented by the complete sequence:
- One ballot per verified, active member per challenge. A member may change the selected entry while voting is open; the database unique constraint prevents a second ballot for the same member/challenge.
- No self-voting. Only reviewer-approved entries with public-display consent are eligible.
- Voter identities are not exposed to the gallery; members see aggregate counts and whether their own vote is recorded.
- Standard voting runs for seven days after the challenge submission deadline. If no eligible entry has 100 votes at that point, the database records one 48-hour extension.
- A winner is finalized only after the persisted deadline. The highest-voted eligible entry wins only if it has at least 100 votes. Ties go to the earliest approved public submission.
- If no entry qualifies after the full voting window, the Owner may refund the funded escrow; the database blocks a refund if any entry has qualified. Reward release/refund is performed in the same database transaction as settlement status updates, with unique winner/escrow records preventing repeat settlement.

The 100-vote rule is a qualification threshold, not a guarantee of a prize: the prize goes to the highest-voted eligible entry only when the leader reaches 100. Apply all migrations in this order: `challenge-popularity-voting.sql`, `challenge-reward-escrow.sql`, `challenge-vote-threshold.sql`, then `challenge-voting-hardening.sql` (respecting the earlier prerequisites documented above). After applying, reload the Supabase schema cache and test with separate verified member accounts before opening a live funded challenge.


### Public challenge entries and one submission per participant

After `challenge-voting-hardening.sql`, run `challenge-public-one-entry-voting.sql` last. It enforces a unique `(challenge_id, user_id)` submission, makes new submissions public immediately, and permits authenticated gallery viewers to create signed previews for public entries while the Storage bucket remains private. The client also checks for an existing entry before upload; the database unique index is the authoritative concurrency-safe enforcement. Existing private submissions are left unchanged to respect the privacy notice shown when they were submitted.
