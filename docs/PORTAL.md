# Customer Portal API contract (portal.zanf.org -> zan-app-api /portal/*)

Server-to-server only. Switched by env `PORTAL_ENABLED=true` (off => 503, and the customer web sign-in block on app.zanf.org is also off).

## Signing
Headers: `X-Portal-Key-Id`, `X-Portal-Timestamp` (unix s, +-300 s), `X-Portal-Nonce` (32 hex, single use, stored in PortalNonce),
`X-Portal-Signature` = hex HMAC-SHA256(secret, `METHOD\nPATH?QUERY\nTIMESTAMP\nNONCE\nsha256hex(rawBody)`).
The acting user is the `uid` query parameter (so it is signed). Keys: env `PORTAL_BRIDGE_KEYS` = `keyId:secret,keyId2:secret2`.
Every call re-loads the user: must be active, role `customer`, with a customerId (taken from the DB row, never from the request).
Unknown id / cross-company record => 404. Responses pass a forbidden-key guard (no money, staff, vendor, internal, Drive fields).

## Routes
- POST /portal/auth/lookup {identifier} (no uid) -> {found, userId?, email?}. Email or mobile; shared mobile or no e-mail => found:false.
- GET /me, /catalogue (ratings), /document-types, /company-contact
- GET /orders?search&status&page, GET /orders/:id (id = `s_<submissionId>` or `o_<orderId>`), POST /orders (submission; idempotent on submissionKey)
- GET /sites/:id, /sites/:id/timeline, PATCH /sites/:id/contacts|access-notes|priority (body.version = site.updatedAt, 409 on mismatch; priority locked from stage 8)
- POST /sites/:id/documents/:typeKey (raw file body), GET /sites/:id/documents/:typeKey/content
- GET /updates?limit, GET /pending-actions, POST /pending-actions/:id/respond
- GET /complaints, GET /complaints/:id, POST /complaints, POST /complaints/:id/comments, POST /complaints/:id/reopen (closed, within 15 days of closedAt)
- POST /uploads?kind&draftId|siteId|complaintId&fileName (RAW body, max 4 MB; type by file signature: jpeg/png/webp/heic/pdf), GET /uploads/:id/content (owner check)

## Data model (additive migration 20261122120000_customer_portal)
Order<->Site is 1:1, so a portal submission creates one Order+Site per DG set, grouped by `PortalSubmission` (unique `submissionKey` = portal draft id = idempotency).
New: Site portal fields, PortalSubmission, ComplaintComment, PortalAttachment (files in the private Supabase Storage bucket portal-uploads, path in storagePath), PortalNonce, Order.portalSubmissionId, place_order grant.

## Deploying the API without a local build (Windows EPERM workaround)
Remote build from the repo root, linked to zan-app-api (`npx vercel link --yes --project zan-app-api`). Crons only register from a physical vercel.json, so, temporarily and never committed:
1. copy docs/remote-deploy.vercel.json to ./vercel.json; create ./api/index.js containing `module.exports = require("../apps/api/dist/index.js").default;` and ./public/index.html (placeholder);
2. `npx vercel deploy --prod --skip-domain --yes --scope ferose-salahudeen-s-projects`;
3. check `npx vercel curl <url>/health` (and /portal/me = 401), and that GET /v13/deployments/<id> lists all three crons and regions bom1;
4. `npx vercel promote <url>`; delete the temporary files.
Live since 23 Nov 2026: dpl_BpiYjMFuaYz5unv1XCYCAvZ8x9FZ (built from feat/customer-portal). Rollback target: dpl_MwxfoHWJpicNH4GKyYacCGiBD718 (no portal routes). Do not deploy from master until feat/customer-portal is merged, or the portal routes disappear.

## Several DG sets per site (24 Nov 2026)
A submission site carries `dgs: [{ ratingKva, ratingUnsure?, dgModel?, dgLocation? }, ...]` (1 to 50 per site, 300 per submission). Each DG becomes its own Order+Site (named "<site> - DG n" when there is more than one), all grouped under the PortalSubmission. The old shape (`ratingKva`, `dgSets`, `dgModel`, `dgLocation` on the site) is still accepted and is expanded into N identical DG sets, so old drafts and clients keep working. No database change.

## Customer locations (multi-location access, 23 Nov 2026)
Tables/columns (additive, migration 20261123160000_customer_locations): CustomerLocation(id, customerId, name, active, createdAt; unique customerId+name), User.customerLocationId, Site.customerLocationId (all nullable). NULL = unchanged behaviour: a user with no location is a **customer admin** (sees everything of the customer); a site with no location is visible to customer admins only.
Scoping lives in ONE place, services/portalScope.ts (siteWhere, orderWhere, complaintWhere, attachmentWhere, pendingWhere); every portal route builds its filter from it, nothing is UI-only. A location user sees only sites of their location and the orders, complaints (raised on those sites; site-less complaints are admin-only), pending actions, updates and files tied to them; drafts and draft uploads are per user. New submissions are stamped with the user's location (admins may send customerLocationId, an ACTIVE location of their own customer). Admin-only list filter: ?location=<id>|none on orders, updates, pending-actions and complaints. A deactivated location locks its users out (identity, sign-in lookup and WhatsApp code all treat them as inactive).
Portal API additions: GET /portal/locations; /portal/me returns { location, isAdmin }. Staff API (permission manage_orders): GET/POST /customers/:id/locations, PUT /customers/:id/locations/:locId {name?, active?}, GET/POST /customers/:id/contacts, PUT /customers/:id/contacts/:userId {name?, email?, phone?, isActive?, customerLocationId|null}, PUT /sites/:id/location {customerLocationId|null}.

## Team (customer-managed subordinates, 11 Dec 2026)
The company's **main contact** (a customer user with no location, `/portal/me` `isAdmin`/`canManageTeam` = true) manages its own location users. No schema change.

| Route | Body (strict: unknown key = 400) | Result |
|---|---|---|
| GET `/portal/team` | - | `{members:[{id,name,email,phone,active,location,main,you}], locations:[active {id,name}]}` |
| POST `/portal/team` | `{name,email,phone?,locationId}` | 201 `{member}` |
| PATCH `/portal/team/:id` | `{name?,email?,phone?(""=clear),locationId?}` | 200 `{member}` |
| POST `/portal/team/:id/deactivate` / `reactivate` | none or `{}` | 200 `{member}`; reactivate = 409 if the member's location is deactivated |

Server-side rules: every route is 403 unless the caller has no location. `customerId` comes from the signed identity. `locationId` is required, never null/empty, and must be an ACTIVE location of the caller's customer, so the portal can never create or promote a main contact (staff still do that via `/customers/:id/contacts`). Targets must be customer-role users of the same customer with a non-null location and not the caller (else 404); writes use `updateMany` with the same filter and require count 1. E-mail unique case-insensitively across all users, mobile unique by last 10 digits (409); P2002 races map to 409. New users get `createdById` = the caller (never returned). Cap 100 customer users per customer. Staff get an info@ alert on every change (no mobile number in the mail). A deactivated member is refused on their next call (identity reload); the portal also revokes their sessions.
