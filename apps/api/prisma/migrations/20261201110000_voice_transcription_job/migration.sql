-- Voice status updates: short-lived transcription jobs (Activepieces callback target). Additive and idempotent.
CREATE TABLE IF NOT EXISTS "VoiceTranscriptionJob" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "audioSha256" TEXT NOT NULL,
    "callbackTokenSha256" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "language" TEXT,
    "nativeText" TEXT,
    "english" TEXT,
    "failureStatus" INTEGER,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VoiceTranscriptionJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "VoiceTranscriptionJob_expiresAt_idx" ON "VoiceTranscriptionJob"("expiresAt");
ALTER TABLE "VoiceTranscriptionJob" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE "VoiceTranscriptionJob" FROM anon, authenticated; END IF;
END $$;
