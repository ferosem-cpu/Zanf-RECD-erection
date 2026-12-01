# Voice status updates (staff, app.zanf.org)

**Screen:** admin-web `/sites/[id]` > "Post a status update". No new screen or login. Needs `change_site_status`
(Erection Engineer and others); a vendor's engineers only on their vendor's sites. Customers are refused.

**Flow:** mic > record (max 60 s) > `POST /sites/:id/voice-status/transcribe?language=auto|ml|ta|kn|hi|en` (raw audio;
stores nothing) > worker checks/edits the English, may re-record or discard > `POST /sites/:id/voice-status`
(same recording + signed 30-minute voice token) > audio to Drive `ZanF_DropBox/Voice status notes`, then a normal
`SiteStageEvent` plus `SiteStageEventVoice` (language, native transcript, machine English, audio reference).

**The confirmed English is customer-visible** exactly like a typed comment (portal timeline and update e-mail).
The recording and native transcript are staff-only.

**Speech service:** Gemini, using the active Gemini row under Settings > Agent providers (its model; must accept audio).
No new key or env var. Needs `AGENT_SECRETS_KEY`, the Drive env vars and `JWT_SECRET`, which the API already uses.
Manual check with your own key: `apps/api/scripts/voiceSample.ts`.

**Suggestions:** stage/status are only pre-selected; backward stages, Commissioned and Customer sign-off are never suggested.

**Migration (flagged, NOT applied):** `20261201100000_site_stage_event_voice` - additive, idempotent, one new table.
Apply it by hand BEFORE deploying this API; without it confirming a voice note and listing voice notes fail
(typed updates are unaffected).

**Known limits:** deleting an order removes the voice rows but leaves the Drive file; no per-user rate limit.
