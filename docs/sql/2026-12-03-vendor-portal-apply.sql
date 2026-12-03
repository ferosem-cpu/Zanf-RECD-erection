-- Vendor portal: apply M1 + M2 + M3 and record them in _prisma_migrations. NOT RUN by the build session.
-- Idempotent: safe to run again. All-or-nothing (one transaction). Apply BEFORE deploying the API from this branch,
-- after a backup. Then run 2026-12-03-vendor-portal-readback.sql. Never use prisma migrate on production.
-- GENERATED from apps/api/prisma/migrations/*/migration.sql: test/vendorSqlDocs.test.ts keeps it in step.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- >>> 20261204100000_vendor_jobs
-- Vendor portal M1: vendor jobs + OTP attempt cap. ADDITIVE and IDEMPOTENT, hand-written.
-- NOT applied to any database by this commit. Apply BEFORE deploying the API that needs it
-- (see docs/sql/2026-12-03-vendor-portal-apply.sql, which also records _prisma_migrations).

ALTER TABLE "WorkOrder" ADD COLUMN IF NOT EXISTS "vendorId" TEXT;
ALTER TABLE "WorkOrder" ADD COLUMN IF NOT EXISTS "dueDate" TIMESTAMP(3);
ALTER TABLE "WorkOrder" ADD COLUMN IF NOT EXISTS "vendorNotes" TEXT;
ALTER TABLE "WorkOrder" ADD COLUMN IF NOT EXISTS "rfqId" TEXT;
CREATE INDEX IF NOT EXISTS "WorkOrder_vendorId_status_idx" ON "WorkOrder"("vendorId", "status");

CREATE TABLE IF NOT EXISTS "WorkOrderEvent" (
    "id" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkOrderEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "WorkOrderEvent_workOrderId_createdAt_idx" ON "WorkOrderEvent"("workOrderId", "createdAt");

ALTER TABLE "OtpCode" ADD COLUMN IF NOT EXISTS "failedAttempts" INTEGER NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkOrder_vendorId_fkey') THEN
    ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkOrderEvent_workOrderId_fkey') THEN
    ALTER TABLE "WorkOrderEvent" ADD CONSTRAINT "WorkOrderEvent_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkOrderEvent_actorUserId_fkey') THEN
    ALTER TABLE "WorkOrderEvent" ADD CONSTRAINT "WorkOrderEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Permission use_vendor_portal, granted to erection_engineer (keyed by key; /vendor/* also needs User.vendorId).
INSERT INTO "Permission" ("id", "key", "name")
SELECT 'perm_use_vendor_portal', 'use_vendor_portal', 'Use vendor.zanf.org'
WHERE NOT EXISTS (SELECT 1 FROM "Permission" WHERE "key" = 'use_vendor_portal');
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r, "Permission" p
WHERE r."key" = 'erection_engineer' AND p."key" = 'use_vendor_portal'
ON CONFLICT DO NOTHING;

-- Lock down (RLS + revoke anon/authenticated); no policies: the app role bypasses RLS.
ALTER TABLE "WorkOrderEvent" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "WorkOrderEvent" FROM anon, authenticated;
-- <<< 20261204100000_vendor_jobs

-- >>> 20261205100000_vendor_rfqs
-- Vendor portal M2: requests for quote. ADDITIVE and IDEMPOTENT, hand-written. Needs M1.
-- NOT applied to any database by this commit (see docs/sql/2026-12-03-vendor-portal-apply.sql).

CREATE TABLE IF NOT EXISTS "Rfq" (
    "id" TEXT NOT NULL,
    "rfqNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "awardedQuoteId" TEXT,
    "awardedAt" TIMESTAMP(3),
    "awardedById" TEXT,
    "cancelReason" TEXT,
    CONSTRAINT "Rfq_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Rfq_rfqNumber_key" ON "Rfq"("rfqNumber");
CREATE INDEX IF NOT EXISTS "Rfq_status_dueAt_idx" ON "Rfq"("status", "dueAt");

CREATE TABLE IF NOT EXISTS "RfqSite" (
    "rfqId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    CONSTRAINT "RfqSite_pkey" PRIMARY KEY ("rfqId", "siteId")
);

CREATE TABLE IF NOT EXISTS "RfqInvite" (
    "id" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "firstViewedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "declineReason" TEXT,
    CONSTRAINT "RfqInvite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RfqInvite_rfqId_vendorId_key" ON "RfqInvite"("rfqId", "vendorId");
CREATE INDEX IF NOT EXISTS "RfqInvite_vendorId_idx" ON "RfqInvite"("vendorId");

CREATE TABLE IF NOT EXISTS "RfqQuote" (
    "id" TEXT NOT NULL,
    "rfqId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "gstPercent" DECIMAL(5,2),
    "notes" TEXT,
    "validUntil" TIMESTAMP(3),
    "leadTimeDays" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "submittedById" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RfqQuote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RfqQuote_rfqId_vendorId_key" ON "RfqQuote"("rfqId", "vendorId");
CREATE INDEX IF NOT EXISTS "RfqQuote_vendorId_idx" ON "RfqQuote"("vendorId");

CREATE TABLE IF NOT EXISTS "RfqQuoteRevision" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "gstPercent" DECIMAL(5,2),
    "notes" TEXT,
    "submittedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RfqQuoteRevision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RfqQuoteRevision_quoteId_revision_key" ON "RfqQuoteRevision"("quoteId", "revision");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqSite_rfqId_fkey') THEN
    ALTER TABLE "RfqSite" ADD CONSTRAINT "RfqSite_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqSite_siteId_fkey') THEN
    ALTER TABLE "RfqSite" ADD CONSTRAINT "RfqSite_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqInvite_rfqId_fkey') THEN
    ALTER TABLE "RfqInvite" ADD CONSTRAINT "RfqInvite_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqInvite_vendorId_fkey') THEN
    ALTER TABLE "RfqInvite" ADD CONSTRAINT "RfqInvite_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqQuote_rfqId_fkey') THEN
    ALTER TABLE "RfqQuote" ADD CONSTRAINT "RfqQuote_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqQuote_vendorId_fkey') THEN
    ALTER TABLE "RfqQuote" ADD CONSTRAINT "RfqQuote_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RfqQuoteRevision_quoteId_fkey') THEN
    ALTER TABLE "RfqQuoteRevision" ADD CONSTRAINT "RfqQuoteRevision_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "RfqQuote"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkOrder_rfqId_fkey') THEN
    ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- RFQ numbers: RFQ/2026-27/0001. Later years are created by the application.
INSERT INTO "DocumentSequence" ("id", "docType", "fiscalYear", "lastNumber")
VALUES ('docseq_rfq_2026_27', 'rfq', '2026-27', 0)
ON CONFLICT ("docType", "fiscalYear") DO NOTHING;

-- Permission manage_rfqs (keyed by role key and permission key).
INSERT INTO "Permission" ("id", "key", "name")
SELECT 'perm_manage_rfqs', 'manage_rfqs', 'Create RFQs, compare and award vendor quotes'
WHERE NOT EXISTS (SELECT 1 FROM "Permission" WHERE "key" = 'manage_rfqs');
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r, "Permission" p
WHERE r."key" IN ('super_admin', 'owner_admin', 'management', 'operations_pm') AND p."key" = 'manage_rfqs'
ON CONFLICT DO NOTHING;

-- Lock down (RLS + revoke anon/authenticated); no policies: the app role bypasses RLS.
ALTER TABLE "Rfq" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "Rfq" FROM anon, authenticated;
ALTER TABLE "RfqSite" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "RfqSite" FROM anon, authenticated;
ALTER TABLE "RfqInvite" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "RfqInvite" FROM anon, authenticated;
ALTER TABLE "RfqQuote" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "RfqQuote" FROM anon, authenticated;
ALTER TABLE "RfqQuoteRevision" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "RfqQuoteRevision" FROM anon, authenticated;
-- <<< 20261205100000_vendor_rfqs

-- >>> 20261206100000_vendor_files
-- Vendor portal M3: files on RFQs, quotes, jobs and status updates (bytes live in the private storage bucket).
-- ADDITIVE and IDEMPOTENT, hand-written. Needs M2. NOT applied to any database by this commit.

CREATE TABLE IF NOT EXISTS "VendorFile" (
    "id" TEXT NOT NULL,
    "vendorId" TEXT,
    "rfqId" TEXT,
    "quoteId" TEXT,
    "workOrderId" TEXT,
    "stageEventId" TEXT,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VendorFile_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "VendorFile_rfqId_idx" ON "VendorFile"("rfqId");
CREATE INDEX IF NOT EXISTS "VendorFile_quoteId_idx" ON "VendorFile"("quoteId");
CREATE INDEX IF NOT EXISTS "VendorFile_workOrderId_idx" ON "VendorFile"("workOrderId");
CREATE INDEX IF NOT EXISTS "VendorFile_vendorId_idx" ON "VendorFile"("vendorId");

-- vendorId is RESTRICT: a NULL vendorId means "staff file", so a delete must never turn a vendor file into one.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorFile_vendorId_fkey') THEN
    ALTER TABLE "VendorFile" ADD CONSTRAINT "VendorFile_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorFile_rfqId_fkey') THEN
    ALTER TABLE "VendorFile" ADD CONSTRAINT "VendorFile_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "Rfq"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorFile_quoteId_fkey') THEN
    ALTER TABLE "VendorFile" ADD CONSTRAINT "VendorFile_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "RfqQuote"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VendorFile_workOrderId_fkey') THEN
    ALTER TABLE "VendorFile" ADD CONSTRAINT "VendorFile_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "VendorFile" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "VendorFile" FROM anon, authenticated;
-- <<< 20261206100000_vendor_files

INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '265b2da9c5ac62f75cde39a38bfdba8e6f4de7da3c63e9f8b515d6e4fff695c4', now(), '20261204100000_vendor_jobs', NULL, NULL, now(), 1
WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261204100000_vendor_jobs');
INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '508821b1565456d8423431bcf5726266c3c69e60d660d422d4483bcd77397115', now(), '20261205100000_vendor_rfqs', NULL, NULL, now(), 1
WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261205100000_vendor_rfqs');
INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
SELECT gen_random_uuid()::text, '2281144548571e720ce6f0bde4a4546984e151e28e3f351877b429589f58adcb', now(), '20261206100000_vendor_files', NULL, NULL, now(), 1
WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261206100000_vendor_files');

COMMIT;
