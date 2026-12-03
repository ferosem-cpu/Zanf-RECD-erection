-- Vendor portal: READ-ONLY checks after 2026-12-03-vendor-portal-apply.sql. Expected results are in the comments.

-- 1. New columns: 5 rows.
SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
WHERE table_schema = 'public' AND ((table_name = 'WorkOrder' AND column_name IN ('vendorId', 'dueDate', 'vendorNotes', 'rfqId'))
   OR (table_name = 'OtpCode' AND column_name = 'failedAttempts'))
ORDER BY table_name, column_name;

-- 2. New tables, all with row level security: 7 rows, every relrowsecurity = true.
SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('WorkOrderEvent', 'Rfq', 'RfqSite', 'RfqInvite', 'RfqQuote', 'RfqQuoteRevision', 'VendorFile') ORDER BY c.relname;

-- 3. No anon/authenticated grants on them: 0 rows.
SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated') AND table_name IN ('WorkOrderEvent', 'Rfq', 'RfqSite', 'RfqInvite', 'RfqQuote', 'RfqQuoteRevision', 'VendorFile');

-- 4. Grants: use_vendor_portal -> erection_engineer; manage_rfqs -> management, operations_pm, owner_admin, super_admin.
SELECT p."key" AS permission, r."key" AS role FROM "RolePermission" rp
JOIN "Role" r ON r."id" = rp."roleId" JOIN "Permission" p ON p."id" = rp."permissionId"
WHERE p."key" IN ('use_vendor_portal', 'manage_rfqs') ORDER BY 1, 2;

-- 5. RFQ number sequence: one row for rfq / 2026-27.
SELECT "docType", "fiscalYear", "lastNumber" FROM "DocumentSequence" WHERE "docType" = 'rfq';

-- 6. Foreign keys: 15 rows.
SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
WHERE contype = 'f' AND (conrelid::regclass::text IN ('"WorkOrderEvent"', '"Rfq"', '"RfqSite"', '"RfqInvite"', '"RfqQuote"', '"RfqQuoteRevision"', '"VendorFile"') OR conname IN ('WorkOrder_vendorId_fkey', 'WorkOrder_rfqId_fkey'))
ORDER BY 1, 2;

-- 7. Migration history: 3 rows with these checksums.
--    20261204100000_vendor_jobs = 265b2da9c5ac62f75cde39a38bfdba8e6f4de7da3c63e9f8b515d6e4fff695c4
--    20261205100000_vendor_rfqs = 508821b1565456d8423431bcf5726266c3c69e60d660d422d4483bcd77397115
--    20261206100000_vendor_files = 2281144548571e720ce6f0bde4a4546984e151e28e3f351877b429589f58adcb
SELECT migration_name, checksum, finished_at, applied_steps_count FROM "_prisma_migrations"
WHERE migration_name IN ('20261204100000_vendor_jobs', '20261205100000_vendor_rfqs', '20261206100000_vendor_files') ORDER BY migration_name;
