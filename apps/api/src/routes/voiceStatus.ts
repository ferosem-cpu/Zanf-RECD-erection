/** Staff-only voice status updates, mounted under /sites. Same permission and vendor scope as
 *  POST /sites/:id/stage-events. transcribe stores nothing; confirm stores audio + event together. */
import express, { Router, type ErrorRequestHandler, type RequestHandler, type Response } from "express";
import { confirmVoiceStatusSchema, PERMISSION_KEY, VOICE_LANGUAGES, type VoiceLanguage } from "@recd/shared";
import { requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { asString } from "../lib/params";
import type { CreatedStageEvent, SiteForStageEvent, StageEventInput, VoiceNoteInput } from "../services/stageEvents";
import {
  audioType, MAX_AUDIO_BYTES, readVoiceToken, sha256, signVoiceToken, suggestFields, VOICE_TOKEN_TTL_MS, VoiceUnavailableError,
  type Lookup, type StageLookup, type Transcriber,
} from "../services/voiceStatus";

export interface VoiceNoteRecord {
  id: string;
  stageEventId: string;
  language: string;
  nativeText: string;
  audioStoragePath: string;
  mimeType: string;
  createdAt: Date;
}
export interface VoiceStatusDeps {
  authenticate: RequestHandler;
  findSite(id: string): Promise<SiteForStageEvent | null>;
  lookups(): Promise<{ stages: StageLookup[]; statuses: Lookup[] }>;
  transcribe: Transcriber;
  storage: {
    configured(): boolean;
    save(name: string, mimeType: string, bytes: Buffer): Promise<string>;
    read(path: string): Promise<Buffer>;
    remove(path: string): Promise<void>;
  };
  createStageEvent(siteId: string, data: StageEventInput, userId: string, voice: VoiceNoteInput): Promise<CreatedStageEvent>;
  notify(site: SiteForStageEvent, event: CreatedStageEvent): Promise<void>;
  listVoiceNotes(siteId: string): Promise<VoiceNoteRecord[]>;
}

export function createVoiceStatusRouter(deps: VoiceStatusDeps): Router {
  const router = Router();
  const canWrite = [deps.authenticate, requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS)];
  const canRead = [deps.authenticate, requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS)];

  /** The site, or null after the refusal has been sent. Customers never reach voice data. */
  async function scopedSite(req: AuthenticatedRequest, res: Response): Promise<SiteForStageEvent | null> {
    if (req.auth!.customerId) { res.status(403).json({ error: "Forbidden" }); return null; }
    const site = await deps.findSite(asString(req.params.id));
    if (!site) { res.status(404).json({ error: "Site not found" }); return null; }
    if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) { res.status(403).json({ error: "Forbidden" }); return null; }
    return site;
  }

  router.post(
    "/:id/voice-status/transcribe",
    ...canWrite,
    express.raw({ type: "audio/*", limit: MAX_AUDIO_BYTES }),
    async (req: AuthenticatedRequest, res) => {
      const site = await scopedSite(req, res);
      if (!site) return;
      const type = audioType(req.headers["content-type"]);
      const audio = req.body as unknown;
      if (!type || !Buffer.isBuffer(audio) || audio.length === 0) return void res.status(415).json({ error: "Send a voice recording (audio)." });
      const language = typeof req.query.language === "string" ? req.query.language : "";
      const languageHint = (VOICE_LANGUAGES as readonly string[]).includes(language) ? (language as VoiceLanguage) : null;

      const { stages, statuses } = await deps.lookups();
      let result;
      try {
        result = await deps.transcribe({ audio, geminiMimeType: type.gemini, languageHint, stages, statuses });
      } catch (err) {
        if (err instanceof VoiceUnavailableError) return void res.status(503).json({ error: err.message });
        throw err;
      }
      if (!result.english) return void res.status(422).json({ error: "No speech was heard. Please record again." });

      res.json({
        language: result.language,
        nativeText: result.nativeText,
        english: result.english,
        suggestion: suggestFields(result, stages, statuses, site.currentStageId),
        voiceToken: signVoiceToken({
          userId: req.auth!.userId, siteId: site.id, audioSha256: sha256(audio),
          language: result.language, nativeText: result.nativeText, englishDraft: result.english,
          expiresAt: Date.now() + VOICE_TOKEN_TTL_MS,
        }),
      });
    },
  );

  router.post("/:id/voice-status", ...canWrite, async (req: AuthenticatedRequest, res) => {
    const parsed = confirmVoiceStatusSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const site = await scopedSite(req, res);
    if (!site) return;

    const { audioBase64, mimeType, voiceToken, ...data } = parsed.data;
    const type = audioType(mimeType);
    const audio = Buffer.from(audioBase64, "base64");
    if (!type || audio.length === 0 || audio.length > MAX_AUDIO_BYTES) return void res.status(415).json({ error: "That recording cannot be saved." });
    const claims = readVoiceToken(voiceToken);
    if (!claims || claims.userId !== req.auth!.userId || claims.siteId !== site.id || claims.audioSha256 !== sha256(audio)) {
      return void res.status(409).json({ error: "This voice note has expired or does not match. Please record again." });
    }
    const { stages, statuses } = await deps.lookups();
    if (!stages.some((s) => s.id === data.stageDefinitionId) || !statuses.some((s) => s.id === data.statusOptionId)) {
      return void res.status(400).json({ error: "Unknown stage or status" });
    }

    const unavailable = "The recording could not be stored, so nothing was saved. Try again, or discard the voice note and type the update.";
    if (!deps.storage.configured()) return void res.status(503).json({ error: unavailable });
    let audioStoragePath: string;
    try {
      audioStoragePath = await deps.storage.save(`voice-${site.id}-${claims.audioSha256.slice(0, 12)}.${type.ext}`, type.mimeType, audio);
    } catch {
      return void res.status(502).json({ error: unavailable });
    }

    let event: CreatedStageEvent;
    try {
      event = await deps.createStageEvent(site.id, data, req.auth!.userId, {
        language: claims.language, nativeText: claims.nativeText, englishDraft: claims.englishDraft,
        audioStoragePath, audioSha256: claims.audioSha256, mimeType: type.mimeType,
      });
    } catch (err) {
      await deps.storage.remove(audioStoragePath).catch(() => undefined);
      if ((err as { code?: string }).code === "P2002") return void res.status(409).json({ error: "This voice note was already posted." });
      console.error("voice-status: saving the update failed (" + ((err as { code?: string }).code ?? (err as Error).name) + ")");
      return void res.status(500).json({ error: "The update could not be saved." });
    }
    // The update is saved; a notification problem must not make the worker post it twice.
    await deps.notify(site, event).catch(() => console.warn("voice-status: notification failed"));
    res.status(201).json(event);
  });

  router.get("/:id/voice-notes", ...canRead, async (req: AuthenticatedRequest, res) => {
    const site = await scopedSite(req, res);
    if (!site) return;
    const notes = await deps.listVoiceNotes(site.id);
    res.json(notes.map((n) => ({ id: n.id, stageEventId: n.stageEventId, language: n.language, nativeText: n.nativeText, createdAt: n.createdAt })));
  });

  router.get("/:id/voice-notes/:noteId/audio", ...canRead, async (req: AuthenticatedRequest, res) => {
    const site = await scopedSite(req, res);
    if (!site) return;
    const note = (await deps.listVoiceNotes(site.id)).find((n) => n.id === asString(req.params.noteId));
    if (!note) return void res.status(404).json({ error: "Not found" });
    let bytes: Buffer;
    try { bytes = await deps.storage.read(note.audioStoragePath); } catch { return void res.status(502).json({ error: "The recording could not be fetched." }); }
    res.setHeader("Content-Type", note.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(bytes);
  });

  // The app's own error handler answers 500 to everything, so an over-long recording is answered here.
  const tooLarge: ErrorRequestHandler = (err, _req, res, next) => {
    if ((err as { type?: string }).type === "entity.too.large") return void res.status(413).json({ error: "The recording is too long. Keep it under a minute." });
    next(err);
  };
  router.use(tooLarge);

  return router;
}
