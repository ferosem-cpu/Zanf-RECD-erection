-- Daily customer WhatsApp summary: drafts awaiting the approver (Dec 2026).
-- NOT APPLIED. Written for review only; apply only after Ferose approves.
-- New table only: no existing table or row is changed.
CREATE TABLE IF NOT EXISTS "CustomerWaDigestDraft" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "approverPhone" TEXT NOT NULL,
    "approverMappingId" TEXT NOT NULL,
    "recipients" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decidedVia" TEXT,
    "decidedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerWaDigestDraft_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CustomerWaDigestDraft_customerId_day_key" ON "CustomerWaDigestDraft"("customerId", "day");
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerWaDigestDraft_day_code_key" ON "CustomerWaDigestDraft"("day", "code");
CREATE INDEX IF NOT EXISTS "CustomerWaDigestDraft_status_day_idx" ON "CustomerWaDigestDraft"("status", "day");

-- Lock down (RLS + revoke anon/authenticated), like the other WhatsApp tables.
ALTER TABLE "CustomerWaDigestDraft" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "CustomerWaDigestDraft" FROM anon, authenticated;
