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
