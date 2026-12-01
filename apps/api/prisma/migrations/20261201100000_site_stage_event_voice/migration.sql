-- Voice status updates: original audio reference + native transcript for a stage event.
-- Additive and idempotent (safe to run twice): one new table, no change to existing tables or rows.
CREATE TABLE IF NOT EXISTS "SiteStageEventVoice" (
    "id" TEXT NOT NULL,
    "stageEventId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "nativeText" TEXT NOT NULL,
    "englishDraft" TEXT NOT NULL,
    "audioStoragePath" TEXT NOT NULL,
    "audioSha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteStageEventVoice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SiteStageEventVoice_stageEventId_key" ON "SiteStageEventVoice"("stageEventId");
CREATE UNIQUE INDEX IF NOT EXISTS "SiteStageEventVoice_audioSha256_key" ON "SiteStageEventVoice"("audioSha256");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SiteStageEventVoice_stageEventId_fkey') THEN
    ALTER TABLE "SiteStageEventVoice" ADD CONSTRAINT "SiteStageEventVoice_stageEventId_fkey" FOREIGN KEY ("stageEventId") REFERENCES "SiteStageEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
ALTER TABLE "SiteStageEventVoice" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "SiteStageEventVoice" FROM anon, authenticated; END IF;
END $$;
