# Buddy production QA checklist

Record tester, date, build/commit, environment, result and evidence for every test. Run first in a non-production Supabase project.

## A. Release prerequisites
- [ ] All database migrations are reviewed and applied in documented dependency order.
- [ ] `database/production-readiness-diagnostics.sql` shows every required table and critical RPC present.
- [ ] Every sensitive table has RLS enabled; no unintended `anon` grants/policies exist.
- [ ] Production secrets are configured in Supabase and absent from browser assets/repository.
- [ ] Auth redirect URLs, CORS origin, site URL, Storage buckets and callback URLs match the production domain.
- [ ] Backups and a restore drill are confirmed.

## B. Authentication and member status
- [ ] Register, email verification, phone verification, sign-in, sign-out and session refresh.
- [ ] Password reset works on local/staging/production allowed redirect URLs.
- [ ] Suspended/deactivated members cannot post, vote, message, transfer coins or withdraw.
- [ ] Unauthenticated users cannot call protected RPCs or Edge Functions.
- [ ] Private profile content and blocked-member interactions are correctly restricted.

## C. Feed and media
- [ ] Create/edit/delete text, image and video posts; validate type/size boundaries.
- [ ] Like/unlike, comment/edit/delete, repost, share and save/unsave.
- [ ] Post creator real name and attribution remain correct after repost.
- [ ] Public bucket contains no private submissions or sensitive media.
- [ ] Users cannot upload into another member's storage folder or read private challenge objects.

## D. Challenge lifecycle and voting
- [ ] Challenge cannot publish with missing required fields or unfunded positive reward.
- [ ] Challenge with zero reward can publish without escrow coin debit.
- [ ] Positive reward challenge reserves exact prize amount atomically; insufficient wallet balance fails cleanly.
- [ ] Submission upload is private until reviewer approval and explicit public-gallery consent.
- [ ] Rejected/resubmission-required entries cannot enter the voting gallery.
- [ ] Unverified, suspended and self-voting accounts are rejected.
- [ ] One member has one ballot per challenge; vote change updates the ballot without increasing unique voter count.
- [ ] Two simultaneous vote requests do not create duplicate ballots or bypass challenge closure.
- [ ] Voting begins at the documented submission deadline; timezone and boundary instants are tested.
- [ ] Standard seven-day period closes correctly; if threshold not reached, exactly one persisted 48-hour extension occurs.
- [ ] Entry needs at least 100 valid votes; sub-threshold challenge cannot pay a winner.
- [ ] Leaderboard tie uses earliest approved public submission consistently.
- [ ] Owner finalisation credits the correct escrow once; repeated calls cannot pay twice.
- [ ] No-qualifier refund is allowed only after the full voting period; funded escrow refunds once.
- [ ] Moderation/removal of an entry during voting has deterministic impact on eligibility and is audited.
- [ ] Winner, creator and participants receive correct notifications; disputes are logged.

## E. Wallet, payments and withdrawals
- [ ] 100 BC = USD 1.00; 10% fee is disclosed and computed server-side.
- [ ] USD amounts retain cents; KES M-Pesa amounts follow the configured rounding rule.
- [ ] M-Pesa STK success, cancellation, timeout, duplicate callback and invalid callback token.
- [ ] PayPal approval, cancellation, capture success, capture mismatch, duplicate capture and replay attempts.
- [ ] Provider reference, currency, amount, order ownership and order status are validated before coin credit.
- [ ] Payment callback/capture retry never duplicates ledger credits.
- [ ] Member transfer: valid recipient, self-transfer rejected, insufficient balance rejected, fee correct, concurrent debit safe.
- [ ] Withdrawal: minimum, invalid destination, insufficient balance, fee and net payout correct.
- [ ] Reject withdrawal returns reserved coins exactly once; paid status requires verified provider receipt.
- [ ] Reconcile every payment/transfer/withdrawal against immutable ledger and provider reports.
- [ ] Real-money payouts remain disabled until approved provider payout automation/manual control is operationally signed off.

## F. Administration and moderation
- [ ] Owner, admin, moderator, reviewer and ordinary member tested using separate accounts.
- [ ] Each admin route checks both authentication and server-side role permissions.
- [ ] Direct RPC/table requests by an unauthorized role are rejected (not just hidden in UI).
- [ ] Owner-only financial, staff appointment, payout and audit operations are denied to other roles.
- [ ] Reviewer cannot review own submission; decisions require reasons where specified and are audited.
- [ ] Moderator can hide/restore according to role but cannot permanently erase protected records.
- [ ] Reports can be opened, assigned/reviewed, escalated, resolved/dismissed with reasons.
- [ ] Member suspension/reactivation, role changes and sensitive settings create audit records.
- [ ] Dashboard metrics reconcile with underlying tables and clearly identify time windows.

## G. Messaging, communities and notifications
- [ ] Messages are restricted to accepted connections; blocked users cannot message.
- [ ] Read state, deletion placeholders, polling/realtime and reconnect behavior.
- [ ] Community join/leave, private membership approval, role restrictions and discussion moderation.
- [ ] Poll vote once, close-time enforcement and accurate aggregate totals.
- [ ] Notifications are deduplicated, preference-aware and linked to the correct resource.

## H. Security, performance and accessibility
- [ ] SQL injection/XSS payloads render as text; unsafe HTML is not injected.
- [ ] Rate limits cover login-sensitive actions, voting, messaging, uploads and payment initiation.
- [ ] Storage MIME/size limits enforced server-side; private objects require signed URLs.
- [ ] Mobile layouts, keyboard navigation, labels, focus states and screen-reader status messages.
- [ ] Load test feed, voting, admin tables and wallet pages; pagination avoids unbounded queries.
- [ ] Logs exclude passwords, bearer tokens, full payment credentials and unnecessary personal data.
- [ ] Monitoring alerts on failed callbacks, stuck pending payments, duplicate references and ledger mismatch.

## I. Sign-off
- [ ] Product owner sign-off
- [ ] Security/RLS sign-off
- [ ] Finance/payment reconciliation sign-off
- [ ] Legal/privacy sign-off
- [ ] Backup/restore sign-off
- [ ] Production deployment and rollback plan approved
