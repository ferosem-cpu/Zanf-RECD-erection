-- Invoice archive (additive, idempotent). Apply by hand per HANDOVER section 7.
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "archivedById" TEXT;
CREATE INDEX IF NOT EXISTS "Invoice_archivedAt_idx" ON "Invoice"("archivedAt");
