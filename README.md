# Buddy — focused social, sharing, and challenges build

This cleaned project focuses on the three product pillars requested:

1. **Connecting people** — member profiles, friend discovery/requests, communities, and messaging pages.
2. **Sharing photos, videos, and conversations** — the Supabase-backed feed supports text posts, image/video attachments, likes, comments, sharing links, reposts, and saves.
3. **Participating in challenges and earning rewards** — challenge pages, private submissions, reviewer approval, popularity-based community voting, winner announcements, Buddy Coin rewards, and a rewards-wallet page are retained.

## What was deferred from this build

Business directories, sponsored videos, advertising campaigns and promotion analytics are outside this focused build. Wallet coin purchases, member transfers and withdrawal requests are retained in the active package; cash-out provider payouts are still manual and must not be described as automated. Duplicate standalone pages for likes, comments, reposts and shared posts were removed because those actions belong in the feed.

## Project layout

- `index.html` — home feed, available to guests and signed-in members.
- `create.html` — authenticated post composer.
- `friends/` — find members, friend requests, suggestions, and blocked members.
- `messages/` — message inbox, chat, and new-message screens.
- `communities/` — communities, members, discussions, announcements, polls, and settings.
- `challenges/` — challenge discovery/details, participation, submissions, achievements, and leaderboard.
- `wallet/wallet.html`, `wallet/transactions.html` — rewards balance/history, M-Pesa and PayPal coin purchases, member transfers and cash-out requests (apply the wallet payment migration and deploy Edge Functions first).
- `admin/` — moderation and challenge/reward management screens.
- `database/` — existing SQL/schema/policy scripts; review against the live Supabase database before applying.
- `js/` and `css/` — application and shared navigation assets.

## Supabase configuration

`js/supabase.js` contains the Supabase project URL and browser-safe publishable key supplied for this project. A publishable key is expected to be present in browser code. **Never put a Supabase service-role/secret key in client-side files.**

The client enables persistent sessions, automatic token refresh, and URL session detection. Database access must be protected by Row Level Security policies.

Password recovery redirects to `/reset-password.html`. Add the local preview URL and deployed URL for that page to the Supabase Auth **Redirect URLs** allow list.

## Feed media setup

The home feed loads the same posts for guests and signed-in members. Run `database/public-posts.sql` in Supabase SQL Editor to grant anonymous read access to feed posts. This makes post text and media URLs publicly readable; creating and interacting with posts still requires sign-in.

The feed accepts images and MP4, WebM, or OGG videos up to 50 MB. Create a Supabase Storage bucket named `buddy-media`. The current feed uses public URLs, so this bucket must be public for the current implementation. Do not store private/sensitive media there. Before supporting private posts, move to a private bucket and signed URLs. Storage policies should restrict uploads to each authenticated user's own `{user_id}/` folder.

## Important implementation status — read before launch

This package is a **focused project cleanup, not a claim that every retained feature is production-complete**.

- Feed posting, media upload, and feed actions have client-side Supabase integration; they depend on the matching database tables, Storage bucket, and RLS policies.
- Authentication helpers and guest feed access are present; test sign-up, verification, sign-in, refresh, and sign-out against the live project.
- The community creation, discussion create/edit, poll creation, and private challenge-submission forms now use Supabase. Apply the reviewed schema, policies, and poll function described in `database/README.md`; create the private challenge-media bucket before accepting uploads.
- Friends, messages, community discovery, discussion creation/editing, discussion comments, poll creation, challenge discovery/submission/review, and notifications have client-side Supabase workflows. Discussion browsing, poll voting/results, saved posts, and wallet/transaction read views are connected by `js/retained-pages.js`. Apply `database/retained-workflows.sql` after `schema.sql` and `policies.sql` to enable secure poll voting. Wallet purchase, transfer and withdrawal actions use the trusted Edge Functions and RPCs described in `supabase/WALLET-SETUP.md`; the browser never writes directly to the coin ledger.
- Challenge rewards must be granted by a trusted database function or server-side function with an auditable ledger. Never update reward balances directly from browser JavaScript.
- Admin pages are only interfaces. Enforce admin roles and every privileged action in database policies/server-side code.
- Public feed visibility, media access, and member privacy must be reviewed before launch.

## Suggested next build order

1. Verify Supabase authentication and feed posting end-to-end.
2. Implement profiles, member search, friend requests, and blocking with RLS.
3. Implement private conversations and realtime messaging.
4. Finish discussion replies/moderation and community poll browsing/voting.
5. Implement challenge submissions, review, and leaderboard calculations.
6. Apply and verify `database/challenge-popularity-voting.sql`; test one-vote-per-member rules, vote changes, closing time, tie-breaking and owner-only reward finalization.
7. Complete sandbox testing and compliance review for the wallet payment baseline in `database/wallet-payments.sql` and `supabase/WALLET-SETUP.md`; automated payout sending and reconciliation remain to be implemented.
8. Complete moderation, reporting, privacy controls, backups, and mobile testing.

## Local preview

Use a local web server or your hosting preview rather than opening pages as `file://`, because Supabase auth redirects, storage requests, and root-relative routes expect a web origin. Set the Supabase Auth Site URL and allowed redirect URLs to match your deployed domain.

## Member profile and discovery improvements in this build

- Member profiles now show profile strength to the signed-in owner, join date, profile cover/avatar, follower counts, and Posts/Photos/Videos filters. Followers and Following counts open paginated lists for the selected profile.
- Private profiles hide their posts and connection lists from visitors who have not been approved. A follow request is marked pending; the profile owner approval policy is included in `database/member_profiles.sql`.
- Explore now includes live member search by full name or username and links to member profiles.
- Profile image uploads are limited to image files up to 5 MB and use the `buddy-profiles` bucket.

## Remaining work before production

This update does not turn every retained screen into a production service. Realtime messaging indicators (the current chat refreshes by polling), notification delivery beyond the database activity triggers, challenge lifecycle and reward ledger, full privacy controls, and end-to-end tests still need dedicated backend work. Member blocking, follow requests, account email/password updates, and the core staff moderation/review RPCs are now connected, but still require the listed SQL migrations and live-project testing. In particular, do not issue rewards from client-side code; use trusted database functions or Supabase Edge Functions. Review all RLS policies and test with separate member accounts before launch.


## Retained page workflows added in this update

- `communities/discussions.html` lists accessible discussions and links to their detail pages.
- `communities/polls.html` loads accessible polls, options and vote totals; signed-in members can vote once in open polls.
- `communities/discussion-comments.html` now uses the shared comment manager for replies.
- `social/saved-posts.html` lists saved posts and lets the owner remove a saved item.
- Wallet and transaction pages read the signed-in member’s own `buddy_coin_ledger` entries. Purchases, transfers and withdrawal requests are processed through guarded backend functions; reward credits are issued only by guarded backend functions.
- `js/uploads.js` provides reusable file type/size validation; Supabase Storage RLS remains the enforcement boundary.

Run `database/retained-workflows.sql` after `schema.sql` and `policies.sql`. The migration allows members to read poll totals for visible polls and submit one final vote in an open poll; it does not allow editing or deleting votes.

### Community announcements and discovery update

The community announcements, pinned discussions and discussion search pages are
now connected to Supabase. Apply `database/community-announcements-pinning.sql`
after the core schema and policies. Publishing and pinning are performed through
role-checked database functions; client-side visibility is not the security
boundary. Validate permissions with separate moderator, ordinary-member and
private-community accounts before production deployment.

### Challenge prize funding

Member-created challenges with positive advertised Buddy Coin prizes must be fully funded from the creator's available wallet balance before publication. The create form uses the `buddy_create_funded_challenge` database RPC to reserve the prize pool in escrow atomically. Escrow is released to the popularity-vote winner when the Buddy owner finalizes results, or refunded through the owner-only refund RPC under the conditions documented in `database/README.md`. Apply `database/challenge-reward-escrow.sql` after the wallet, admin, review, and popularity-voting migrations. Business/platform-sponsored challenges are not enabled until separate sponsor treasury accounts are configured.


Challenge voting qualification: after applying `database/challenge-popularity-voting.sql` and `database/challenge-reward-escrow.sql`, also apply `database/challenge-vote-threshold.sql`, followed by `database/challenge-voting-hardening.sql`. The hardening migration persists the voting deadline and makes vote/close decisions concurrency-safe. Every winning entry must reach at least 100 valid votes. If none does by the standard seven-day close, voting extends once by 48 hours; if still unmet, the challenge is inconclusive and the Owner may refund the escrow.

## Administration centre additions
The administration dashboard now includes owner-only operational shortcuts for payment orders, fee reporting, wallet transfers and administrative audit history. The new pages are read-only reporting surfaces and intentionally do not perform direct financial mutations in the browser. Existing server-side wallet Edge Functions/RPCs remain responsible for payment verification, coin crediting, withdrawals and ledger changes.

New pages: `admin/payment-management.html`, `admin/financial-reports.html`, `admin/wallet-transfers.html`, and `admin/audit-logs.html`. They use the existing `wallet_payment_orders`, `wallet_transaction_fees`, `wallet_transfers` and `admin_audit_log` tables and require the existing wallet and admin migrations to have been applied. Financial pages are owner-only and respect the existing RLS policies.


## Production readiness audit (28 December 2026)

The latest ZIP review and source-level corrections are documented in `docs/PRODUCTION-READINESS-AUDIT.md`. Before launch, run `database/production-readiness-diagnostics.sql` against the target Supabase project and complete `tests/PRODUCTION-QA-CHECKLIST.md`. This ZIP-only audit did not apply migrations or verify live provider transactions. Automated M-Pesa B2C/PayPal Payouts and automated reconciliation remain unimplemented; keep real-money withdrawals behind an operational release gate until those controls are approved and tested.


### Profile self-action visibility fix

On the signed-in member's own profile, Follow and Block/Unblock controls are hidden immediately, disabled, stripped of handlers, and protected against direct self-action calls. They remain available when viewing another member's profile, subject to authentication and blocking state.


Public challenge submissions: after applying the challenge voting migrations (including `database/challenge-voting-hardening.sql`), run `database/challenge-public-one-entry-voting.sql` last. It enforces one submission per participant per challenge, publishes new entries immediately, and allows gallery viewers to create signed previews from the private challenge media bucket. Existing private submissions are intentionally not made public retroactively; obtain the submitter's permission before changing their visibility.


### Overall challenge leaderboard
Apply `database/challenge-overall-leaderboard.sql` after the challenge voting/winner migrations and public one-entry migration. The overall score is **100 points per finalized challenge win plus one point per valid vote received** across finalized, approved public entries. Likes, comments, and shares do not count. The leaderboard shows the top 50 members and separately returns the signed-in member's own rank, even when outside the top 50. Rankings update when the owner finalizes challenge results.
