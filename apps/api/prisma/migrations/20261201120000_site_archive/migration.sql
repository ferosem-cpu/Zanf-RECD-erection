-- Site archive (additive, idempotent). Apply by hand per HANDOVER section 7.
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS "archivedById" TEXT;
CREATE INDEX IF NOT EXISTS "Site_archivedAt_idx" ON "Site"("archivedAt");
