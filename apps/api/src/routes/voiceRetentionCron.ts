/** Daily Vercel Cron for the three-day voice retention (services/voiceRetention.ts). Same protection as
 *  agentCron.ts: `Authorization: Bearer $CRON_SECRET`, and closed when CRON_SECRET is unset. */
import { Router } from "express";
import type { VoiceRetentionResult } from "../services/voiceRetention";

export function createVoiceRetentionCronRouter(deps: { secret: () => string | undefined; run: () => Promise<VoiceRetentionResult> }): Router {
  const router = Router();
  router.get("/cron/expire-voice-notes", async (req, res) => {
    const secret = deps.secret();
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return void res.status(401).json({ error: "Unauthorized" });
    res.json(await deps.run());
  });
  return router;
}
