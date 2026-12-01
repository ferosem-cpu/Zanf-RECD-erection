/** Production wiring for the voice status router. */
import { authenticate } from "../middleware/auth";
import { prisma } from "../lib/prisma";
import { decryptSecret } from "../lib/crypto";
import { createDriveFolder, deleteDriveFile, downloadDriveFile, driveConfigured, findDriveFolder, getDriveFolderId, uploadDriveFile } from "../lib/googleDrive";
import { loadActiveProvidersInOrder } from "../agent/providers/factory";
import { createVoiceStatusRouter } from "../routes/voiceStatus";
import { createStageEvent, findSiteForStageEvent, notifyStageEvent } from "./stageEvents";
import { createGeminiTranscriber, type GeminiConfig } from "./voiceTranscriber";

const AUDIO_FOLDER = "Voice status notes";

async function geminiConfigs(): Promise<GeminiConfig[]> {
  const rows = await loadActiveProvidersInOrder();
  const configs: GeminiConfig[] = [];
  for (const row of rows) {
    if (!row.baseUrl?.includes("generativelanguage.googleapis.com")) continue;
    try { configs.push({ apiKey: decryptSecret(row.apiKeyCiphertext), model: row.model }); } catch { /* unreadable row: try the next */ }
  }
  return configs;
}

async function audioFolderId(): Promise<string> {
  const root = getDriveFolderId();
  return ((await findDriveFolder(AUDIO_FOLDER, root)) ?? (await createDriveFolder(AUDIO_FOLDER, root))).id;
}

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
  transcribe: createGeminiTranscriber(geminiConfigs),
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
