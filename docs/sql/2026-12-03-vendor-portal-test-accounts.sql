-- Vendor portal: two TEST vendors with one TEST user each (no password: sign in with the e-mailed code).
-- NOT RUN by the build session. Idempotent: re-runs do nothing. Run after the apply script.
-- Remove again with 2026-12-03-vendor-portal-test-accounts-remove.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- TEST Vendor Alpha
INSERT INTO "Vendor" ("id", "name", "status", "contactName", "contactEmail", "approvedAt")
SELECT 'test_vendor_alpha', 'TEST Vendor Alpha', 'approved', 'TEST Vendor Alpha User', 'ferosem+zanvendor1@gmail.com', now()
WHERE NOT EXISTS (SELECT 1 FROM "Vendor" WHERE "name" = 'TEST Vendor Alpha' OR lower("contactEmail") = 'ferosem+zanvendor1@gmail.com');

INSERT INTO "User" ("id", "name", "email", "passwordHash", "isActive", "mustChangePassword", "title", "roleId", "vendorId")
SELECT 'test_vendor_alpha_user', 'TEST Vendor Alpha User', 'ferosem+zanvendor1@gmail.com', NULL, true, false, 'TEST account', r."id", v."id"
FROM "Role" r, "Vendor" v
WHERE r."key" = 'erection_engineer' AND v."name" = 'TEST Vendor Alpha' AND lower(v."contactEmail") = 'ferosem+zanvendor1@gmail.com'
  AND NOT EXISTS (SELECT 1 FROM "User" WHERE lower("email") = 'ferosem+zanvendor1@gmail.com');

-- TEST Vendor Beta
INSERT INTO "Vendor" ("id", "name", "status", "contactName", "contactEmail", "approvedAt")
SELECT 'test_vendor_beta', 'TEST Vendor Beta', 'approved', 'TEST Vendor Beta User', 'ferosem+zanvendor2@gmail.com', now()
WHERE NOT EXISTS (SELECT 1 FROM "Vendor" WHERE "name" = 'TEST Vendor Beta' OR lower("contactEmail") = 'ferosem+zanvendor2@gmail.com');

INSERT INTO "User" ("id", "name", "email", "passwordHash", "isActive", "mustChangePassword", "title", "roleId", "vendorId")
SELECT 'test_vendor_beta_user', 'TEST Vendor Beta User', 'ferosem+zanvendor2@gmail.com', NULL, true, false, 'TEST account', r."id", v."id"
FROM "Role" r, "Vendor" v
WHERE r."key" = 'erection_engineer' AND v."name" = 'TEST Vendor Beta' AND lower(v."contactEmail") = 'ferosem+zanvendor2@gmail.com'
  AND NOT EXISTS (SELECT 1 FROM "User" WHERE lower("email") = 'ferosem+zanvendor2@gmail.com');

COMMIT;

-- Check: 2 rows, both approved, both users linked to their own TEST vendor with role erection_engineer.
SELECT v."name" AS vendor, v."status", u."name" AS user_name, u."email", u."isActive", r."key" AS role
FROM "User" u JOIN "Vendor" v ON v."id" = u."vendorId" JOIN "Role" r ON r."id" = u."roleId"
WHERE lower(u."email") IN ('ferosem+zanvendor1@gmail.com', 'ferosem+zanvendor2@gmail.com') ORDER BY v."name";
