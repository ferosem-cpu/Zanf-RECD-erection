# Voice status updates (staff, app.zanf.org)

**Screen:** admin-web `/sites/[id]` > "Post a status update". No new screen or login. Needs `change_site_status`
(Erection Engineer and others); a vendor's engineers only on their vendor's sites. Customers are refused.
portal.zanf.org (customers) is unchanged.

**Flow**
1. Mic > record (stops itself at 28 s) > `POST /sites/:id/voice-status/transcribe` (no language picker or parameter: the spoken language is always auto-detected).
   The API stores a 10-minute job row and posts the audio to the Activepieces webhook (HMAC-signed). Answers `{jobId}`.
2. The Activepieces flow calls Sarvam `speech-to-text` (`saaras:v4`) twice: `mode=translate` with trade-word
   `keyterms` (`KEYTERMS` in the flow definition) for English, `mode=transcribe` for the native text. It sends no
   `language_code`, retries both with a second key on 401/402/403/429, and posts the result to `POST /voice-flow/callback`
   (shared secret header + one-time per-job token).
3. The browser polls `GET /sites/:id/voice-status/jobs/:jobId`; the worker checks/edits the English, may re-record or discard.
4. `POST /sites/:id/voice-status` (same recording + signed 30-minute voice token): audio to Drive
   `ZanF_DropBox/Voice status notes`, a normal `SiteStageEvent` plus `SiteStageEventVoice`; the job row is deleted.

**The confirmed English is customer-visible** exactly like a typed comment (portal timeline and update e-mail).
The recording and native transcript are staff-only.

**Activepieces** (project `RYV0R9XP0pfXxjEXc7czf`)
- Flow `Zan voice status (Sarvam)`, id `PxgvVnnsHvmNjz7xeXXU6`,
  webhook `https://cloud.activepieces.com/api/v1/webhooks/PxgvVnnsHvmNjz7xeXXU6`
- Definition: `apps/api/scripts/voiceFlow.mjs` (no secrets). After editing, import, read back, apply
  `restoreFormSchemas`, import again, publish (otherwise the audio is sent as text).
- Connections: `voice-sarvam-key-1`, `voice-sarvam-key-2`, `voice-callback-secret`. The webhook HMAC secret is in the
  trigger settings (visible to project members and in flow exports).
- **Activepieces keeps run data (audio, transcripts) for 30 days. This cannot be shortened on Cloud** (checked
  1 Dec 2026): `executionDataRetentionDays: 3` on the project is refused (HTTP 409, must be between 30 and 30);
  `POST /v1/flow-runs/archive` only sets `archivedAt` and keeps the payloads; there is no run delete endpoint.

**API env vars** (no Sarvam or Activepieces admin key is needed by the API)
`VOICE_FLOW_WEBHOOK_URL`, `VOICE_FLOW_WEBHOOK_SECRET`, `VOICE_FLOW_CALLBACK_SECRET`, and
`VOICE_CALLBACK_BASE_URL` (public base URL of this API, e.g. the production API URL; falls back to `VERCEL_URL`, which
Vercel Deployment Protection would block). Plus the existing Drive vars and `JWT_SECRET`.

**Three-day retention (our copy only)**
`GET /agent/cron/expire-voice-notes` (Vercel Cron daily 20:15 UTC, `Authorization: Bearer $CRON_SECRET`) removes, for
every `SiteStageEventVoice` older than 72 h, the Drive file (permanent delete) and then the row. The `SiteStageEvent`
and its English comment stay. If Drive refuses, the row stays and is retried next day (answer and log: counts only).
A recording therefore lives 3 to about 4 days. Not covered: Drive files whose row went with a deleted order, and
unconfirmed `VoiceTranscriptionJob` rows (still cleared only at the next recording).

**Suggestions:** stage/status are only pre-selected, from a few unmistakable English phrases; backward stages,
Commissioned and Customer sign-off are never suggested.

**Migrations (flagged, NOT applied):** `20261201100000_site_stage_event_voice` and
`20261201110000_voice_transcription_job` - additive, idempotent, new tables only. Apply by hand BEFORE deploying this
API; without them voice recording fails (typed updates are unaffected).

**Known limits:** 30 s Sarvam limit; deleting an order removes the voice rows but leaves the Drive file (the retention job cannot find it); no per-user
rate limit; unconfirmed job rows linger until the next recording after they expire.
