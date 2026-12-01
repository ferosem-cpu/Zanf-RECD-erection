/** Production wiring for the voice status router. */
import { authenticate } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { createDriveFolder, deleteDriveFile, downloadDriveFile, driveConfigured, findDriveFolder, getDriveFolderId, uploadDriveFile } from "../lib/googleDrive";
import { createVoiceFlowCallbackRouter, createVoiceStatusRouter } from "../routes/voiceStatus";
import { createVoiceRetentionCronRouter } from "../routes/voiceRetentionCron";
import { expireVoiceNotes } from "./voiceRetention";
import { createStageEvent, findSiteForStageEvent, notifyStageEvent } from "./stageEvents";
import { createVoiceFlow, type VoiceJobStore } from "./voiceStatus";

const AUDIO_FOLDER = "Voice status notes";

async function audioFolderId(): Promise<string> {
  const root = getDriveFolderId();
  return ((await findDriveFolder(AUDIO_FOLDER, root)) ?? (await createDriveFolder(AUDIO_FOLDER, root))).id;
}

/** Where the flow posts its result: VOICE_CALLBACK_BASE_URL, else this deployment's own Vercel URL. */
const callbackUrl = () => {
  const base = process.env.VOICE_CALLBACK_BASE_URL || (process.env.VERCEL_URL ? "https://" + process.env.VERCEL_URL : "");
  return base ? base.replace(/\/$/, "") + "/voice-flow/callback" : undefined;
};

const jobs: VoiceJobStore = {
  create: async (job) => {
    await prisma.voiceTranscriptionJob.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.voiceTranscriptionJob.create({ data: job });
  },
  get: (id) => prisma.voiceTranscriptionJob.findUnique({ where: { id } }),
  complete: async (id, result) => (await prisma.voiceTranscriptionJob.updateMany({ where: { id, status: "pending" }, data: result })).count === 1,
  remove: async (id) => { await prisma.voiceTranscriptionJob.deleteMany({ where: { id } }); },
};

export const voiceFlowCallbackRouter = createVoiceFlowCallbackRouter({ secret: () => process.env.VOICE_FLOW_CALLBACK_SECRET, jobs });

export const voiceRetentionCronRouter = createVoiceRetentionCronRouter({
  secret: () => process.env.CRON_SECRET,
  run: () => expireVoiceNotes({
    now: new Date(),
    store: {
      listCreatedBefore: (cutoff, limit) => prisma.siteStageEventVoice.findMany({
        where: { createdAt: { lt: cutoff } }, orderBy: { createdAt: "asc" }, take: limit, select: { id: true, audioStoragePath: true },
      }),
      remove: async (id) => { await prisma.siteStageEventVoice.deleteMany({ where: { id } }); },
    },
    removeFile: (path) => deleteDriveFile(path.slice("drive:".length)),
    log: (message) => console.log(message),
  }),
});

export const voiceStatusRouter = createVoiceStatusRouter({
  authenticate,
  findSite: findSiteForStageEvent,
  lookups: async () => {
    const [stages, statuses] = await Promise.all([
      prisma.stageDefinition.findMany({ orderBy: { sequenceOrder: "asc" } }),
      prisma.statusOption.findMany({ where: { domain: "site_stage" }, orderBy: { sequenceOrder: "asc" } }),
    ]);
    return { stages, statuses };
  },
  flow: createVoiceFlow(() => ({ webhookUrl: process.env.VOICE_FLOW_WEBHOOK_URL, secret: process.env.VOICE_FLOW_WEBHOOK_SECRET, callbackUrl: callbackUrl() })),
  jobs,
  // Original audio goes to the company Google Drive (private; this code never changes sharing).
  storage: {
    configured: driveConfigured,
    save: async (name, mimeType, bytes) => "drive:" + (await uploadDriveFile(name, mimeType, bytes, await audioFolderId())).id,
    read: (path) => downloadDriveFile(path.slice("drive:".length)),
    remove: (path) => deleteDriveFile(path.slice("drive:".length)),
  },
  createStageEvent,
  notify: notifyStageEvent,
  listVoiceNotes: async (siteId) => {
    const rows = await prisma.siteStageEventVoice.findMany({ where: { stageEvent: { siteId } }, orderBy: { createdAt: "desc" } });
    return rows;
  },
});
