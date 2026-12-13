# Vendor portal (vendor.zanf.org)

Built on branch `feat/vendor-portal`. `apps/vendor-web` (Next 15) calls zan-app-api from the browser with the
same JWT login. No new repo, database role or secret; CORS unchanged.

## Sign-in
- E-mail + 6-digit code (`/auth/email-otp/*`); password tab (`/auth/login`) for older vendor logins.
- Only accounts with a `vendorId` stay signed in (`GET /vendor/me`). Token in `localStorage` key `zan_vendor_token`.
- A code dies after 5 wrong guesses (all one-time-code doors).
- 6-digit code by WhatsApp: see below.
- Staff invite: app.zanf.org > Vendors > (approved vendor) **Users** > Invite user. Creates an `erection_engineer`
  with no password. The contact login created at vendor approval already exists: use **Re-send invite** for it.

## WhatsApp sign-in code
The login page tab "WhatsApp code" takes the registered mobile number, or the account e-mail ("use the number on my account").

| Route (public, same per-IP limiter as the other sign-in routes) | Body | Answer |
|---|---|---|
| `POST /auth/wa-otp/request` | exactly one of `{phone}` or `{email}` | always 200 `{ok, message}` with one fixed message; 400 bad shape; 429 limiter |
| `POST /auth/wa-otp/verify` | `{phone\|email, code}` | `{token, user:{id,name,role,customerId,vendorId}}`; else 401 `Invalid or expired code` |

- Only active `erection_engineer` logins of an approved vendor. Customers and staff never (customers: portal.zanf.org).
- The recipient is always the number stored on the user's row; a typed number is only a lookup key.
- By phone, nothing is sent when two active vendor users share the number, or any customer or staff login also has it.
  Those people use the e-mail code.
- The code is an ordinary `OtpCode` (10 minutes, one use, 5 wrong guesses), so verify accepts a code from either channel.
  Verify does not depend on the send switch.
- Delivery is the existing WhatsApp bridge outbox (marker group `otp`). Limits: 3 per number per 15 minutes and 60 per
  hour in total, **shared with customer-portal codes**. A code that is not queued is cancelled.
- Poll and claim re-check the user, vendor status, number and send policy; a failed check discards the row.
- Code: `routes/vendorWaLogin.ts`, `services/vendorWaPolicy.ts`, `createVendorWaOtpQueue` in `services/portalWaOtp.ts`.
- Staff set the number at app.zanf.org > Vendors > **Users** (invite, or Set / Change mobile; `POST /vendors/:id/users`
  with `phone`, `PUT /vendors/:id/users/:userId/phone`, manage_vendors). Stored as +91XXXXXXXXXX; a number already on
  another login is refused. The general Users page still saves numbers as typed; lookups normalise them.

Send switch, read on every request (zan-app-api env, names only):

| `VENDOR_WHATSAPP_ENABLED` | `VENDOR_WHATSAPP_ALLOWLIST` (comma list of numbers) | Codes are sent to |
|---|---|---|
| `false` | anything | nobody |
| unset, `true` or anything else | has entries | only the listed numbers (no valid entry = nobody) |
| `true` | unset or blank | every eligible vendor user |
| unset or anything else | unset or blank | nobody (default) |

The WhatsApp tab is always shown. While sending is off, it answers with the same message and no code arrives.

## WhatsApp "new job" notice (Dec 2026)
When a job becomes visible to a vendor (created for a vendor, moved to another vendor, a draft released, or an RFQ
awarded), each active engineer of that vendor whose number the switch above allows gets one WhatsApp: job and order
number, site, address (+ map link when GPS is set), site contact persons, DG kVA/model, each RECD (rating, kVA, count),
total RECDs, due date and the vendor.zanf.org link. Contact names and phones are included on Ferose's instruction,
although the vendor portal pages still hide them.
- Same switch and allow-list as sign-in codes; nothing is sent while vendor WhatsApp is off.
- Outbox marker: waGroup `jobnotice`, inboundId `job:<workOrderId>:<userId>:<10-min bucket>`, mappingId `job:<userId>`;
  12 h TTL; not counted against the sign-in code limits. Poll and claim re-check the engineer, the number, the policy
  and that the job is still that vendor's and not draft/cancelled; otherwise the row is discarded.
- Code: `services/vendorJobWhatsapp.ts`, `queueVendorJobNotice` in `services/whatsappBridgeProd.ts`; test `vendorJobWhatsapp`.
- Assigning a site to a new vendor (`/sites/:id/assign-vendor`) creates that vendor's job on it (Dec 2026,
  `services/siteVendorJob.ts`): status assigned, task type installation, title "Installation of RECD - <site>",
  the site's engineer as assignee only if that person belongs to the vendor, same `WO-YYYY-NNNNN` number and first
  status event as POST /work-orders. It then sends the job notices above in place of the "site assigned" e-mail.
  No job when the site is finished or archived, or the vendor already has a job there that is not cancelled;
  then the old "site assigned" e-mail goes out as before and no WhatsApp.
- Sites given to a vendor before this change: `apps/api/scripts/backfillSiteVendorJobs.ts` (dry run by default;
  `--apply`, optional `--notify`).

## Scope rules (all in `services/vendorScope.ts`; out of scope = 404)
| Record | A vendor sees |
|---|---|
| Jobs (WorkOrder) | its own `vendorId`, never drafts, never on a finished site (below) |
| Sites / timeline | assigned to it and open, or carrying one of its visible jobs; another vendor's comments are blanked |

A finished site is one whose current stage is Commissioned or Customer sign-off, or that is archived. Its jobs and
timeline drop out of the vendor portal (404), whatever the job's own status (Dec 2026, `openSiteWhere`).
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
API, WhatsApp sign-in: `VENDOR_WHATSAPP_ENABLED`, `VENDOR_WHATSAPP_ALLOWLIST` (table above; unset = no sends).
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
`rfqLifecycle`, `vendorBills`, `vendorFiles`, `vendorInvite`, `vendorWaPolicy`, `vendorWaLogin`, `vendorEmailAllowlist`, `otpAttempts`, `vendorAgentTools`,
`vendorMigrations`, `vendorSchemaSql`, `vendorSqlDocs`, and the slice-0 files `billsVendorDeny`,
`siteDetailVendorProjection`, `siteWriteVendorGuard`. `test/_vendorWorld.ts` is an in-memory database that
evaluates `where` and ignores `select`. No test touches a real database, so the SQL itself is unproven until applied.

## Known limits
- A number shared as described above gets no WhatsApp code; use the e-mail code.
- The hourly WhatsApp code budget is shared with customers, and its count-then-insert is not atomic.
- Reassigning a site does not move or close the previous vendor's jobs on it (they can no longer post site status).
- No vendor owner / engineer split: everyone at a vendor sees that vendor's jobs, RFQs, quotes and bills.
- No vendor bill upload, password management, offline mode or agent tools for RFQs.
