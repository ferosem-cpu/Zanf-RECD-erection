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
