/** Voice status updates for field staff: speech (ml/ta/kn/hi/en, always auto-detected) -> English draft + native transcript, through the
 *  Activepieces flow (scripts/voiceFlow.mjs, Sarvam), and the signed "voice token" that carries the result to the
 *  confirm call. No status update or recording is saved until the worker confirms. Audio and transcripts are never logged. */
import crypto from "node:crypto";
import { STAGE_KEY, STATUS_OPTION_KEY, VOICE_LANGUAGES } from "@recd/shared";

export const MAX_AUDIO_BYTES = 2_500_000; // base64 of it stays under Vercel's 4.5 MB and Activepieces' 5 MB request limits
export const JOB_TTL_MS = 10 * 60_000;
export const VOICE_TOKEN_TTL_MS = 30 * 60_000;

/** Browser MediaRecorder types -> the label used in the data URL sent to the flow (Activepieces refuses a type
 *  with digits in it, so mp4/m4a are relabelled; Sarvam reads the bytes). null = not accepted. */
const AUDIO_TYPES: Record<string, { dataUrlType: string; ext: string }> = {
  "audio/webm": { dataUrlType: "audio/webm", ext: "webm" },
  "audio/mp4": { dataUrlType: "audio/m-a", ext: "m4a" },
  "audio/m4a": { dataUrlType: "audio/m-a", ext: "m4a" },
  "audio/x-m4a": { dataUrlType: "audio/m-a", ext: "m4a" },
  "audio/ogg": { dataUrlType: "audio/ogg", ext: "ogg" },
  "audio/wav": { dataUrlType: "audio/wav", ext: "wav" },
  "audio/mpeg": { dataUrlType: "audio/mpeg", ext: "mp3" },
};
export function audioType(contentType: string | undefined): { mimeType: string; dataUrlType: string; ext: string } | null {
  const mimeType = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const t = AUDIO_TYPES[mimeType];
  return t ? { mimeType, ...t } : null;
}

export interface Lookup { id: string; key: string; label: string }
export interface StageLookup extends Lookup { sequenceOrder: number; active?: boolean }

export const VOICE_UNAVAILABLE = "Voice transcription is not available right now. Please type the update.";
export const VOICE_NOT_UNDERSTOOD = "The recording could not be processed. Record again, under half a minute, or type the update.";

export interface VoiceJob {
  id: string;
  siteId: string;
  userId: string;
  audioSha256: string;
  callbackTokenSha256: string;
  status: string; // pending | done | failed
  language: string | null;
  nativeText: string | null;
  english: string | null;
  failureStatus: number | null;
  expiresAt: Date;
}
export type VoiceJobResult = Pick<VoiceJob, "status" | "language" | "nativeText" | "english" | "failureStatus">;
export interface VoiceJobStore {
  /** Also removes expired rows: they hold unconfirmed transcripts. */
  create(job: VoiceJob): Promise<void>;
  get(id: string): Promise<VoiceJob | null>;
  /** Only a pending job can be completed; false if it already was. */
  complete(id: string, result: VoiceJobResult): Promise<boolean>;
  remove(id: string): Promise<void>;
}

export interface FlowRequest {
  jobId: string;
  callbackToken: string;
  audio: Buffer;
  dataUrlType: string;
}
export interface VoiceFlow {
  configured(): boolean;
  send(request: FlowRequest): Promise<void>;
}

export const signFlowBody = (secret: string, body: string) => crypto.createHmac("sha256", secret).update(body).digest("hex");

/** Hands a recording to the Activepieces webhook. Only audio and job identifiers leave the API:
 *  no site, customer or user details. */
export function createVoiceFlow(config: () => { webhookUrl?: string; secret?: string; callbackUrl?: string }, fetchImpl: typeof fetch = fetch): VoiceFlow {
  return {
    configured: () => { const c = config(); return !!(c.webhookUrl && c.secret && c.callbackUrl); },
    async send(r) {
      const c = config();
      const body = JSON.stringify({
        jobId: r.jobId,
        callbackUrl: c.callbackUrl,
        callbackToken: r.callbackToken,
        audio: "data:" + r.dataUrlType + ";base64," + r.audio.toString("base64"),
      });
      const res = await fetchImpl(c.webhookUrl!, { method: "POST", headers: { "Content-Type": "application/json", "x-voice-signature": signFlowBody(c.secret!, body) }, body, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error("voice flow answered HTTP " + res.status);
    },
  };
}

/** Reads the flow's callback: for each Sarvam call, the first or (if that key was refused) the second attempt. */
export function readFlowResult(payload: Record<string, unknown>): VoiceJobResult {
  type Attempt = { status?: unknown; body?: unknown; errorStatus?: unknown };
  const attempts = (name: string) => [payload[name + "1"], payload[name + "2"]].filter((a): a is Attempt => !!a && typeof a === "object");
  const ok = (name: string) => attempts(name).find((a) => Number(a.status) === 200 && !!a.body && typeof a.body === "object")?.body as Record<string, unknown> | undefined;
  const failureStatus = (name: string) => Number(attempts(name).map((a) => a.errorStatus || a.status).filter(Boolean).pop() ?? 0) || 0;
  const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 4000) : "");
  const translated = ok("translate");
  const transcribed = ok("transcribe");
  if (!translated || !transcribed) {
    return { status: "failed", language: null, nativeText: null, english: null, failureStatus: failureStatus(translated ? "transcribe" : "translate") };
  }
  const language = str(transcribed.language_code).split("-")[0].toLowerCase();
  return {
    status: "done",
    language: (VOICE_LANGUAGES as readonly string[]).includes(language) ? language : "other",
    nativeText: str(transcribed.transcript),
    english: str(translated.transcript),
    failureStatus: null,
  };
}

/** Conservative reading of the English text: a key only for an unmistakable phrase, otherwise null. */
export function matchStageStatus(english: string): { stageKey: string | null; statusKey: string | null } {
  const t = english.toLowerCase();
  const one = <T>(rules: [RegExp, T][]) => { const hits = rules.filter(([re]) => re.test(t)); return hits.length === 1 ? hits[0][1] : null; };
  const done = "(is |are |was |were |has been |have been )?(fully |completely )?(done|completed|finished)\\b";
  const stageKey = one<string>([
    // Measuring stages and "Structure completed" are retired (Dec 2026): structure work is one stage.
    [new RegExp("\\bstructure (work )?" + done), STAGE_KEY.STRUCTURE_BUILDING],
    [/\b(started|doing) (the )?installation\b|\binstallation (work )?(is )?(going on|in progress|has started|started)\b/, STAGE_KEY.INSTALLING],
    [/\b(started|doing) (the )?testing\b|\btesting (is )?(going on|in progress|has started|started)\b/, STAGE_KEY.TESTING],
  ]);
  // Key awaiting_scaffolding_materials is shown as "Cladding is pending" (Dec 2026).
  const cladding = /\bcladding\b[^.]{0,30}\b(pending|remaining|not (yet )?(done|started|finished|completed))\b|\b(pending|remaining)\b[^.]{0,20}\bcladding\b/.test(t);
  const statusKey = cladding
    ? STATUS_OPTION_KEY.AWAITING_SCAFFOLDING_MATERIALS
    : /\bpostpon\w*/.test(t) ? STATUS_OPTION_KEY.POSTPONE_TO_TOMORROW
    : /\b(unit|recd|material)s?\b[^.]{0,25}\bnot (yet )?(arrived|come|received)/.test(t) ? STATUS_OPTION_KEY.MATERIAL_NOT_ARRIVED
    : /\b(pending|remaining)\b/.test(t) ? STATUS_OPTION_KEY.PENDING
    : /\b(work|job) (is |has been )?(fully |completely )?(done|completed|finished)\b/.test(t) ? STATUS_OPTION_KEY.DONE
    : null;
  return { stageKey, statusKey };
}

/** Stages a voice note may never pre-select: choosing them tells the customer the job is finished. */
const NEVER_SUGGESTED: string[] = [STAGE_KEY.COMMISSIONED, STAGE_KEY.CUSTOMER_SIGNOFF];

/** Turns matched keys into ids to pre-select. Unknown, backward or "finished" stages are dropped. */
export function suggestFields(result: { stageKey: string | null; statusKey: string | null }, stages: StageLookup[], statuses: Lookup[], currentStageId: string) {
  const current = stages.find((s) => s.id === currentStageId);
  const stage = stages.find((s) => s.key === result.stageKey);
  const stageOk = stage && stage.active !== false && !NEVER_SUGGESTED.includes(stage.key) && (!current || stage.sequenceOrder >= current.sequenceOrder);
  return {
    stageDefinitionId: stageOk ? stage.id : null,
    statusOptionId: statuses.find((s) => s.key === result.statusKey)?.id ?? null,
  };
}

export interface VoiceClaims {
  jobId: string;
  userId: string;
  siteId: string;
  audioSha256: string;
  language: string;
  nativeText: string;
  englishDraft: string;
  expiresAt: number;
}
export const sha256 = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

// A key of its own, derived from JWT_SECRET, so a voice token can never be used as (or made from) a login token.
const tokenKey = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set");
  return crypto.createHmac("sha256", secret).update("voice-status-token-v1").digest();
};
const mac = (payload: string) => crypto.createHmac("sha256", tokenKey()).update(payload).digest("base64url");

export function signVoiceToken(claims: VoiceClaims): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return payload + "." + mac(payload);
}
export function readVoiceToken(token: string, now = Date.now()): VoiceClaims | null {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as VoiceClaims;
  return claims.expiresAt > now ? claims : null;
}
