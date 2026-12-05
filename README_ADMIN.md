# Synapse Admin Panel

The panel is served by the backend at `/admin`. The page itself contains no account data; every admin API requires a valid Synapse access token and a matching user ID in the backend `ADMIN_USER_IDS` environment variable. There is no admin signup or public admin role.

## Enable access

1. Choose the existing Synapse account that should be the administrator. Look up its ID in PostgreSQL, for example:

   ```sql
   SELECT id, username FROM users WHERE username = 'your-username';
   ```

2. Set that ID in the backend environment (never in the Flutter app or browser):

   ```env
   ADMIN_USER_IDS=the-user-id
   ```

   Multiple explicitly authorized IDs can be comma-separated. With the variable empty, all admin APIs deny access.

3. Apply the schema to the exact database configured for the deployed backend, then regenerate the client:

   ```sh
   bunx prisma db push
   bunx prisma generate
   ```

   If your deployment applies SQL manually, use [prisma/admin_panel_migration.sql](./prisma/admin_panel_migration.sql) against that same database. It adds only the suspension flag, invoice payment ID, and refund-request table. Do not deploy the admin backend before this schema update is applied.

   If the backend starts before the migration is applied, the normal app API remains available, but gym suspension enforcement is temporarily skipped and a warning is logged.

4. Configure the Razorpay webhook to include `payment.failed` as well as the existing subscription events. Failed subscription payments will be recorded from that point forward; historical failures cannot be reconstructed if their payment IDs were not stored.

5. Deploy the backend and open `/admin`. Sign in with the authorized account's normal username and password. The access token is kept in browser session storage and cleared by Sign out.

## Panel contents

Overview reports gyms, users, active members, subscription states, Synapse subscription revenue, recorded gym collections, unpaid invoices, failed payments, and processed refunds. Gym rows show owner, members, plan, billing state, and gym-specific revenue. Admin actions create or activate/deactivate plans, extend active trials, suspend/restore gyms, and initiate a full Razorpay refund for a paid subscription invoice with an available payment ID.

Refund requests are stored with their gateway status and reference. Refunds are only available for platform subscription invoices; regular gym payments currently have no gateway payment reference in the data model. Gym suspension blocks authenticated access to that gym's APIs. Existing accounts keep their existing roles; only IDs in `ADMIN_USER_IDS` pass the admin API gate.

## WhatsApp messaging

The WhatsApp tab controls Utility and Marketing message prices and the low-balance threshold, Omni templates and their visibility, manual wallet credits, and per-gym free Utility message grants. Every gym starts with 100 free Utility messages; admin grants add to that gym's allowance. Free messages are reserved and counted safely during concurrent sends, and a definitive provider failure/cancellation returns the free message to the allowance. Unknown delivery outcomes consume the allowance because the message may have been delivered. After the free allowance, prices default to ₹0.25 per Utility message and ₹1.00 per Marketing/promotional message. Bulk quotes calculate the free and paid portions and verify the cumulative paid balance before sending. Apply [prisma/whatsapp_messaging_migration.sql](./prisma/whatsapp_messaging_migration.sql) to the backend database before deploying this feature, then run `bunx prisma generate`. The migration is additive and does not drop existing tables or records. Do not run `prisma migrate reset` against a database containing application data.

Owners can select up to 100 members per campaign, review the server-calculated free/paid message split and cost before sending, and choose fewer recipients or top up when paid messages exceed the wallet balance. The free allowance applies to Utility messages only; Marketing messages are paid. For members without a recorded category-specific confirmation, the owner confirms the selected recipients in one step; that confirmation is recorded per member and category, rather than prompting separately for every member on every send. This is an attestation that the members have actually opted in, not a substitute for their permission. Members who have opted out cannot be included. The Fee Reminders page lists active memberships expiring in the next 10 days or already expired, supports manual template sends with a server-calculated quote, and lets the owner configure up to 10 automatic reminders at offsets before, on, or after expiry. Each step has its own visible, approved Utility or Marketing template and uses the same consent, wallet, free-Utility allowance, idempotency, and delivery-refund path as manual sends. Both the birthday and fee-reminder jobs check every 30 minutes (48 passes per job per day) and interpret saved send times in Asia/Kolkata; owners can select `:00` or `:30` times only. Older saved times are adjusted to a 30-minute slot in the app and web UI and must be saved to confirm the change. A temporarily insufficient balance is retried on a later pass, without resending recipients already recorded for that reminder or birthday. The WhatsApp communication page contains approved templates, message history, and paginated wallet ledger history. Birthday messaging accepts any visible, approved template whose name starts with `birthday`; owners choose the template for each manual wish and select one for automatic wishes. Automated sends require members with recorded consent. A recharge is picked up on the next 30-minute pass, provided the send is still due that day. Wallet top-ups are manual: verify payment before crediting and include a clear reference note.

Birthday templates with exactly two body placeholders always map `{{1}}` to the member name and `{{2}}` to the gym name, even if an older saved template mapping says otherwise.

Before deploying fee-reminder automation, apply [prisma/fee_reminders_migration.sql](./prisma/fee_reminders_migration.sql) after [prisma/whatsapp_messaging_migration.sql](./prisma/whatsapp_messaging_migration.sql), then run `npm run prisma:generate`. The migration only adds per-gym schedules and their template rules; it does not modify existing memberships or WhatsApp messages. The 30-minute scheduler runs in the backend process, so keep the production API worker running and apply the migration before deploying code that reads these tables. No manual restart action is needed after a wallet top-up: the next scheduler pass resumes eligible, not-yet-recorded recipients.

If the WhatsApp migration was applied before adding the opt-out timestamps, reapply the same SQL file before deploying this backend version. Its `IF NOT EXISTS` additions are safe to run again and preserve existing data.

WhatsApp delivery uses Webenor Omni's `POST /v1/messages` endpoint. Set `OMNI_API_KEY` only in the backend server environment; never put it in the mobile app or web app, and do not commit it. The default HTTPS delivery callback is `https://api.gosynapse.in/api/v1/webhooks/omni`; on startup the backend registers a WhatsApp-only Omni webhook and stores its signing secret encrypted in the database using `JWT_ACCESS_SECRET`. If the public API has a different URL, set the optional backend-only `OMNI_WEBHOOK_URL` to that final HTTPS URL. The callback verifies Standard Webhooks signatures against the raw request body, deduplicates events, and applies newer statuses without allowing out-of-order events to overwrite them.

The backend sends from the connected number configured by `OMNI_WHATSAPP_PHONE` (default `+918586948252`); configure this backend-only value if the intended number changes. In `/admin`, authorized admins can create templates with Omni, sync provider status, edit or delete them, and show/hide approved Utility or Marketing templates in the owner app. A new or edited template must be approved by WhatsApp before it can be shown. In the template editor, map each numbered blank once: for example, set `{{1}}` to “Member's name,” `{{2}}` to “Gym name,” and `{{3}}` to “Membership end date.” The admin form suggests mappings from the template wording and previews sample filled text, but an admin must confirm the choices because WhatsApp supplies only numbered placeholders, not their meaning. Saved mappings are used automatically for later sends; the send API takes the member/template IDs and fills the values from the member and gym records. The `fee_reminder` template gets the matching three suggestions automatically. The server validates template mappings during quote/preflight and again before reserving a wallet charge. A successful send is only queued, not delivered: the app and web history show queued, sent, delivered, read, failed, cancelled, and unconfirmed states. A definitive failure/cancellation refunds the Synapse wallet exactly once. An `unknown` outcome remains charged and is never automatically resent because delivery may have happened. Omni request IDs and stable error codes are retained for support. Provider refusals refund the local reservation; the backend retries transient 5xx/timeouts with the same idempotency key and waits for Omni's `Retry-After` on rate limits.

For temporary Omni request debugging, set backend environment variable `OMNI_LOG_REQUEST_BODY=true` and restart the service. This writes the Omni endpoint, full message body, and numbered template parameter values to backend logs; the body includes member phone numbers and personalized text, but not the API key. Enable it only for controlled troubleshooting, restrict access to those logs, then set it back to `false` (the default) and restart.

Omni's default account-wide limit is 600 requests/minute across channels; the integration honors rate-limit responses rather than assuming capacity. Meta's business-initiated WhatsApp tier starts at 250 unique recipients per rolling 24 hours across the number portfolio and can change with account quality/tier. Keep within the provider's current tier; do not treat the API request-rate limit as the WhatsApp recipient quota.

ReReapply [prisma/whatsapp_messaging_migration.sql](./prisma/whatsapp_messaging_migration.sql) to add the Omni status/refund and free-quota fields plus webhook-event tables to an existing WhatsApp deployment and update any old default rates (23/90 paise) to 25/100 paise, then run `npm run prisma:generate`. The migration only changes rates still at the previous defaults; custom prices are preserved. After a gym's 100 included Utility messages and any admin-granted extra quota are used, Utility messages cost ₹0.25 each and Marketing/promotional messages cost ₹1.00 each from the Synapse wallet; the provider API key and its separate provider billing remain server-side.

The birthday feature also requires the additive WhatsApp migration above and a generated Prisma client. The birthday endpoints return month-matched member records and persist each gym's approved birthday template and local send time. Automatic sending checks current wallet affordability for the complete eligible birthday group, records sends through the same wallet/idempotency service as manual messages, and only sends to members with explicit opt-in and no opt-out. Low-balance push notifications use the existing wallet alert mechanism.

## Refer and Earn

Before deploying referral support, apply [prisma/referrals_migration.sql](./prisma/referrals_migration.sql) to the same database used by the API, then run `bunx prisma generate`. The migration only adds a nullable owner referral-code column, referral records, wallet-ledger attribution, indexes, foreign keys, and an enum value. It is safe to reapply and does not drop or rewrite existing tables or records. Apply it after [prisma/whatsapp_messaging_migration.sql](./prisma/whatsapp_messaging_migration.sql), because referral rewards use the WhatsApp wallet and ledger.

Only owners with an active paid plan can obtain/share their persistent referral code. Existing eligible owners receive a code the first time they open the Referrals page after deployment; it is stored once and remains unchanged. A new owner enters it while registering; the seven-day window starts when the server accepts the code. Gym setup and the paid subscription payment must both be completed before the deadline. The verified Razorpay payment webhook credits ₹100 (10,000 paise) to each owner's WhatsApp wallet in one idempotent database transaction and sends push notifications. The admin-only `/api/v1/admin/referrals` API and Referrals tab report attribution, progress, expiry, wallet credits, and per-referrer totals. Apply the migration before deploying the updated API or app; do not use `prisma migrate reset` or `db push` against production data as part of this rollout.
