/** Three-day retention of the staff-only voice sidecar: the recording in Drive and its SiteStageEventVoice row (native
 *  transcript, machine English). The SiteStageEvent and its confirmed English comment are never touched.
 *  The Drive file goes first. If Drive refuses (anything but "already gone"), the row stays so the next run can retry;
 *  removing it would leave a recording nothing points to. Only counts are logged. */
export const VOICE_RETENTION_MS = 3 * 24 * 60 * 60_000;
/** Far above a few days of recordings; the rest waits for the next run. */
const BATCH = 500;

export interface ExpiringVoiceNote { id: string; audioStoragePath: string }
export interface VoiceRetentionStore {
  /** Oldest first. */
  listCreatedBefore(cutoff: Date, limit: number): Promise<ExpiringVoiceNote[]>;
  /** Must succeed if the row is already gone. */
  remove(id: string): Promise<void>;
}
export interface VoiceRetentionResult { expired: number; deleted: number; failed: number }

export async function expireVoiceNotes(deps: {
  now: Date;
  store: VoiceRetentionStore;
  /** Must succeed if the file is already gone. */
  removeFile(audioStoragePath: string): Promise<void>;
  log(message: string): void;
}): Promise<VoiceRetentionResult> {
  const rows = await deps.store.listCreatedBefore(new Date(deps.now.getTime() - VOICE_RETENTION_MS), BATCH);
  const result = { expired: rows.length, deleted: 0, failed: 0 };
  for (const row of rows) {
    try {
      if (row.audioStoragePath.startsWith("drive:")) await deps.removeFile(row.audioStoragePath);
      await deps.store.remove(row.id);
      result.deleted++;
    } catch {
      result.failed++;
    }
  }
  deps.log(`voice retention: expired=${result.expired} deleted=${result.deleted} failed=${result.failed}`);
  return result;
}
