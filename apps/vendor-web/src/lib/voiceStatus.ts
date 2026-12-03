// Copied from apps/admin-web/src/lib/voiceStatus.ts (same API contract, docs/VOICE_STATUS.md). Keep in step.
/** Pure logic of the voice status button: what a transcription changes in the update form, how re-record and
 *  discard undo it, and what is sent on confirm. */
/** Names for the detected language, shown as a result ("Heard in Tamil"). The worker never picks one. */
const LANGUAGE_NAMES: Record<string, string> = {
  ml: "മലയാളം (Malayalam)",
  ta: "தமிழ் (Tamil)",
  kn: "ಕನ್ನಡ (Kannada)",
  hi: "हिन्दी (Hindi)",
  en: "English",
};

export const transcribePath = (siteId: string) => `/sites/${siteId}/voice-status/transcribe`;

/** Sarvam's real-time API refuses audio of 30 seconds or more. */
export const MAX_RECORDING_MS = 28_000;
export const POLL_EVERY_MS = 1_500;
export const POLL_FOR_MS = 60_000;

/** Asks until the transcription is ready. Failures are thrown by `fetchJob` itself (the API answers 4xx/5xx). */
export async function waitForTranscription(
  fetchJob: () => Promise<Transcription | { status: "pending" }>,
  sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = Date.now,
): Promise<Transcription> {
  const until = now() + POLL_FOR_MS;
  while (now() < until) {
    await sleep(POLL_EVERY_MS);
    const job = await fetchJob();
    if ("english" in job) return job;
  }
  throw new Error("The translation is taking too long. Record again, or type the update.");
}
export const languageLabel = (code: string) => LANGUAGE_NAMES[code] ?? "Other language";

export interface FormFields { stageId: string; statusId: string; comment: string }
export interface Transcription {
  language: string;
  nativeText: string;
  english: string;
  suggestion: { stageDefinitionId: string | null; statusOptionId: string | null };
  voiceToken: string;
}
export interface VoiceDraft {
  language: string;
  nativeText: string;
  voiceToken: string;
  audioBase64: string;
  mimeType: string;
  /** Form values from before the voice note, restored on discard / re-record. */
  before: FormFields;
  suggested: { stage: boolean; status: boolean };
}

/** Fills the form from a transcription. Stage / status change only when the server suggested one. */
export function applyTranscription(form: FormFields, t: Transcription, audio: { base64: string; mimeType: string }): { form: FormFields; draft: VoiceDraft } {
  const { stageDefinitionId: stage, statusOptionId: status } = t.suggestion;
  return {
    form: { stageId: stage ?? form.stageId, statusId: status ?? form.statusId, comment: t.english },
    draft: {
      language: t.language, nativeText: t.nativeText, voiceToken: t.voiceToken, audioBase64: audio.base64, mimeType: audio.mimeType,
      before: form,
      suggested: { stage: !!stage && stage !== form.stageId, status: !!status && status !== form.statusId },
    },
  };
}

/** What to post on confirm: always what is in the form now (the worker may have edited it). */
export function confirmBody(form: FormFields, draft: VoiceDraft) {
  return {
    stageDefinitionId: form.stageId,
    statusOptionId: form.statusId,
    comment: form.comment.trim(),
    audioBase64: draft.audioBase64,
    mimeType: draft.mimeType,
    voiceToken: draft.voiceToken,
  };
}

/** The first recording format this browser supports (Chrome/Android: webm; iPhone Safari: mp4). */
export function pickRecordingType(isSupported: (type: string) => boolean): string | undefined {
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(isSupported);
}
