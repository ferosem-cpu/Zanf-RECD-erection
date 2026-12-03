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
