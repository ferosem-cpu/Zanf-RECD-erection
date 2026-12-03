# Vendor portal (vendor.zanf.org)

Built on branch `feat/vendor-portal`. `apps/vendor-web` (Next 15) calls zan-app-api from the browser with the
same JWT login. No new repo, database role or secret; CORS unchanged.

## Sign-in
- E-mail + 6-digit code (`/auth/email-otp/*`); password tab (`/auth/login`) for older vendor logins.
- Only accounts with a `vendorId` stay signed in (`GET /vendor/me`). Token in `localStorage` key `zan_vendor_token`.
- A code dies after 5 wrong guesses (all one-time-code doors).
- Staff invite: app.zanf.org > Vendors > (approved vendor) **Users** > Invite user. Creates an `erection_engineer`
  with no password. The contact login created at vendor approval already exists: use **Re-send invite** for it.

## Scope rules (all in `services/vendorScope.ts`; out of scope = 404)
| Record | A vendor sees |
|---|---|
| Jobs (WorkOrder) | its own `vendorId`, never drafts |
| Sites / timeline | assigned to it, or carrying one of its visible jobs; another vendor's comments are blanked |
| RFQs | invited **and** actually sent; own quote, own revisions, own files, staff RFQ documents |
| Bills / payments | the Supplier linked to the vendor (`Supplier.vendorId`); deleted bills never |
| Files | own uploads, or staff documents on a visible RFQ |

Never: other vendors, invite lists or counts, winners or award amounts, customer contacts, order values, bill
attachments, extraction data or rejection reasons. `lib/vendorProjection.ts` checks every `/vendor/*` response.
`/vendor/*` needs permission `use_vendor_portal` **and** a vendorId.

## API
Vendor: `GET /vendor/me|dashboard|jobs|jobs/:id|sites/:id/timeline|rfqs|rfqs/:id|bills|payments|files/:id/content`,
`POST /vendor/jobs/:id/status|notes`, `PUT /vendor/rfqs/:id/quote`, `POST /vendor/rfqs/:id/withdraw|decline`,
`POST /vendor/uploads?kind=job_photo|status_photo&jobId=` or `kind=quote_doc&rfqId=` (raw body, 4 MB, type by
signature), `POST /vendor/files/:id/link {stageEventId}`. Status and voice use the existing
`/sites/:id/stage-events` and `/sites/:id/voice-status/*`; those comments are customer-visible, job notes are not.

Staff: `GET/POST /vendors/:id/users`, `POST .../:userId/resend-invite` (manage_vendors); `/work-orders` accepts
`vendorId, dueDate, vendorNotes` and `?vendorId=&siteId=`, plus `/work-orders/vendors`, `/:id/events`,
`/:id/files[/:fileId/content]` (manage_work_orders); `/rfqs` list, create, edit draft, `send|close|extend|cancel|award`,
`files`, `vendors` (manage_rfqs; award with a job also needs manage_work_orders).

## Rules
- Job vs site: the site must be unassigned or already the job's vendor (else 409); an unassigned site is claimed.
- Vendor job moves: assigned > in_progress > completed only (also on the old `/work-orders` route).
- Quotes: open only while the RFQ is `sent` and before `dueAt` (server clock, shown in IST). Every save adds a
  revision. Decline withdraws a live quote; quoting again un-declines. Quote amounts are not payables.
- Award: after close or deadline, a submitted quote of that RFQ; invitees learn only awarded / not awarded.
- Bills: money from `services/payables.ts`; due only on verified / approved / partially paid; TDS counted once.
- Existing routes for vendor accounts (slice 0): no `/bills/*`, site costs or supplier shortcut; sites, work orders
  and complaints without order value or customer contacts; no customer PO files; `/meta/sites` scoped; writes only on
  own sites; the agent's bill tools and order lookup refuse them.

## Environment (names only)
API, both optional: `VENDOR_EMAIL_ALLOWLIST` (comma list; `local+*@domain` allowed; filters vendor-recipient
notification e-mails only, never the sign-in code), `VENDOR_PORTAL_URL` (default https://vendor.zanf.org).
Existing SMTP_*, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (files), JWT_SECRET and voice variables are reused.
vendor-web: `NEXT_PUBLIC_API_URL` only.

## Database (hand-applied; never `prisma migrate` on production)
Migrations `20261204100000_vendor_jobs`, `20261205100000_vendor_rfqs`, `20261206100000_vendor_files`.
Run `docs/sql/2026-12-03-vendor-portal-apply.sql` (all three + history rows, one transaction), then
`...-readback.sql`. Test accounts: `...-test-accounts.sql` and `...-test-accounts-remove.sql`.
**All three must be applied before this API is deployed**: Prisma selects every column, so sign-in codes and work
orders would fail with 500 otherwise.

## Deploy and rollback
1. Back up. Dry-run the apply script once with its final `COMMIT` changed to `ROLLBACK` (the SQL has never run on
   Postgres and production has drifted). Then apply it and run the read-back.
2. Set `VENDOR_EMAIL_ALLOWLIST` on zan-app-api BEFORE building: env changes reach only new deployments.
3. Merge locally with `git merge --no-ff` (a team member's commit; a Claude-authored HEAD was BLOCKED before). Do not
   push master yet.
4. API from that commit: remote build (docs/PORTAL.md) with `--skip-domain`; record the live deployment id first;
   check `/health` 200, `/vendor/me` 401, `/rfqs` 401, three crons, region bom1; promote.
5. Only then push master (builds admin-web, which calls the new routes).
6. Vercel project zan-vendor (settings: `apps/vendor-web/README.md`). `NEXT_PUBLIC_API_URL` must be set before the
   first build (it is baked into the bundle and the CSP). Add the Ignored Build Step only after the first
   production deploy succeeds. Then the domain and CNAME.
Rollback: API alias to the recorded id AND roll admin-web back with it (it needs the new routes); zan-vendor instant
rollback. The migrations are additive and stay.

## Tests
API: `vendorIsolation`, `vendorRfqIsolation` (actor x route matrix), `vendorProjection`, `vendorScope`, `vendorJobs`,
`rfqLifecycle`, `vendorBills`, `vendorFiles`, `vendorInvite`, `vendorEmailAllowlist`, `otpAttempts`, `vendorAgentTools`,
`vendorMigrations`, `vendorSchemaSql`, `vendorSqlDocs`, and the slice-0 files `billsVendorDeny`,
`siteDetailVendorProjection`, `siteWriteVendorGuard`. `test/_vendorWorld.ts` is an in-memory database that
evaluates `where` and ignores `select`. No test touches a real database, so the SQL itself is unproven until applied.

## Known limits
- Reassigning a site does not move or close the previous vendor's jobs on it (they can no longer post site status).
- No vendor owner / engineer split: everyone at a vendor sees that vendor's jobs, RFQs, quotes and bills.
- No vendor bill upload, password management, offline mode or agent tools for RFQs.
