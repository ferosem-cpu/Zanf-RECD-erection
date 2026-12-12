/** Approval step for the daily customer WhatsApp summary (services/customerWaDigest.ts).
 *
 * The daily run never queues a customer message directly. It saves one draft per customer per IST day
 * (CustomerWaDigestDraft) and sends the approver (CUSTOMER_WA_DIGEST_APPROVER_PHONE, a Super Admin with an enabled
 * WhatsApp sender mapping) one WhatsApp message with a short code. Only then:
 *   - "YES <code>" from that approver's own number, or Approve on the tracker page, queues the customer messages;
 *   - "SKIP <code>", or Skip on the tracker page, sends nothing;
 *   - no answer by 20:00 IST sends nothing (the draft just stays pending and is shown as expired).
 * A customer row is only handed to the bridge while an APPROVED draft lists that user, number and exact text.
 *
 * Approval rows: waGroup "digestapr", inboundId "digapr:<draftId>" (the request) or "digack:<inboundId>" (the answer
 * to a YES/SKIP), mappingId "digapr:<mappingId>". The recipient number only ever comes from the approver's sender
 * mapping. Nothing here logs a number or a text. */
import { DIGEST_GROUP, digestOnFor, istDayKey, type DigestPolicy } from "./customerWaDigest";
import type { NewOutbox } from "./whatsappBridge";
import type { MappingRow, WaUserContext } from "../agent/whatsapp/policy";

export const APPROVAL_GROUP = "digestapr";
export const APPROVAL_ACK_TTL_MS = 30 * 60_000;
export const MAX_RECIPIENT_TEXT = 1500;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ID = /^[A-Za-z0-9_-]{1,60}$/;

// ---------- drafts ----------

export type DraftStatus = "pending" | "approved" | "skipped";
export interface DraftRecipient { userId: string; name: string; scope: string; phoneE164: string; text: string }
export interface DigestDraft {
  id: string; customerId: string; customerName: string; day: string; code: string; status: DraftStatus;
  approverPhone: string; approverMappingId: string; recipients: DraftRecipient[]; expiresAt: Date;
  decidedAt: Date | null; decidedVia: "whatsapp" | "tracker" | null; decidedByUserId: string | null; createdAt: Date;
}
export type NewDraft = Pick<DigestDraft, "customerId" | "customerName" | "day" | "code" | "approverPhone" | "approverMappingId" | "recipients" | "expiresAt">;

export interface DraftStore {
  /** Unique (customerId, day) and (day, code): returns the existing draft (created=false) on a duplicate customer/day. */
  create(d: NewDraft): Promise<{ draft: DigestDraft; created: boolean }>;
  findById(id: string): Promise<DigestDraft | null>;
  findByCode(day: string, code: string): Promise<DigestDraft | null>;
  findApproved(customerId: string, day: string): Promise<DigestDraft | null>;
  /** Newest first, drafts of the last `days` IST days. */
  listRecent(sinceDay: string): Promise<DigestDraft[]>;
  /** Only while pending. False when the draft was already decided. */
  setRecipients(id: string, recipients: DraftRecipient[]): Promise<boolean>;
  /** Conditional pending -> status. False when someone decided it first. */
  decide(id: string, status: Exclude<DraftStatus, "pending">, meta: { via: "whatsapp" | "tracker"; userId: string | null; at: Date }): Promise<boolean>;
}

export const newDraftCode = (rand: () => number = Math.random) =>
  Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length) % CODE_ALPHABET.length]).join("");

export const isExpired = (d: Pick<DigestDraft, "expiresAt" | "day">, now: Date) => now >= d.expiresAt || istDayKey(now) !== d.day;
/** What the tracker shows: pending past 20:00 IST reads as expired. */
export const shownStatus = (d: DigestDraft, now: Date): DraftStatus | "expired" => (d.status === "pending" && isExpired(d, now) ? "expired" : d.status);

const fmtTime = (t: Date) => t.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

/** The message the approver gets: the fullest version (the one with the most sites), who gets what, and how to answer. */
export function buildApprovalText(d: Pick<DigestDraft, "customerName" | "code" | "recipients" | "expiresAt">, trackerBase: string): string {
  const fullest = [...d.recipients].sort((a, b) => b.text.length - a.text.length)[0];
  const lines = [
    "*Approve today's customer update?*",
    d.customerName.trim().slice(0, 80) + " - " + d.recipients.length + (d.recipients.length === 1 ? " person" : " people"),
    "",
    ...d.recipients.map((r) => "- " + r.name.slice(0, 60) + " (" + r.scope.slice(0, 40) + ")"),
    "",
    "Message:",
    fullest ? fullest.text : "",
    "",
    "Reply YES " + d.code + " to send it, or SKIP " + d.code + " to skip.",
    "To edit it first: " + trackerBase.replace(/\/+$/, "") + "/settings/whatsapp-digests",
    "Nothing is sent if you don't answer by " + fmtTime(d.expiresAt) + ".",
  ];
  return lines.join("\n");
}

// ---------- approval rows ----------

const ROW_REQ = /^digapr:([A-Za-z0-9_-]{1,60})$/;
const ROW_ACK = /^digack:([A-Za-z0-9_-]{1,60})$/;
const ROW_MAP = /^digapr:([A-Za-z0-9_-]{1,60})$/;
export const isApprovalRow = (r: { waGroup: string; inboundId: string; mappingId: string }) =>
  r.waGroup === APPROVAL_GROUP && (ROW_REQ.test(r.inboundId) || ROW_ACK.test(r.inboundId)) && ROW_MAP.test(r.mappingId);
export const isApprovalMarked = (r: { waGroup: string; inboundId: string; mappingId: string }) =>
  r.waGroup === APPROVAL_GROUP || r.inboundId.startsWith("digapr:") || r.inboundId.startsWith("digack:") || r.mappingId.startsWith("digapr:");

export const approvalRequestRow = (d: Pick<DigestDraft, "id" | "approverMappingId" | "approverPhone" | "expiresAt">, text: string): NewOutbox => ({
  inboundId: "digapr:" + d.id, mappingId: "digapr:" + d.approverMappingId, waGroup: APPROVAL_GROUP,
  recipientPhone: d.approverPhone, recipientLid: null, text, expiresAt: d.expiresAt,
});

/** The approver: an enabled, unpaused sender mapping on the configured number, for an active Super Admin. */
export const isApprover = (m: MappingRow | null, u: WaUserContext | null, p: DigestPolicy): boolean =>
  !!m && !!u && !!p.approverPhone && m.enabled && !m.aiPaused && m.phoneE164 === p.approverPhone && u.userId === m.userId && u.isActive && u.roleKey === "super_admin";

/** Poll/claim re-check for approval rows: the approver still qualifies on the same number; a request also needs its
 * draft still pending, not expired, and addressed to this mapping. */
export async function reauthorizeApprovalRow(
  row: { waGroup: string; inboundId: string; mappingId: string; recipientPhone: string; recipientLid: string | null },
  deps: { policy: () => DigestPolicy; findMapping: (id: string) => Promise<MappingRow | null>; loadUser: (userId: string) => Promise<WaUserContext | null>; drafts: Pick<DraftStore, "findById">; now: Date },
): Promise<boolean> {
  try {
    if (!isApprovalRow(row) || row.recipientLid) return false;
    const mappingId = ROW_MAP.exec(row.mappingId)![1];
    const p = deps.policy();
    if (!p.enabled || p.approverPhone !== row.recipientPhone) return false;
    const m = await deps.findMapping(mappingId);
    if (!m || m.phoneE164 !== row.recipientPhone) return false;
    if (!isApprover(m, await deps.loadUser(m.userId), p)) return false;
    const req = ROW_REQ.exec(row.inboundId);
    if (!req) return true; // an answer to a YES/SKIP: short-lived, approver re-checked above
    const d = await deps.drafts.findById(req[1]);
    return !!d && d.status === "pending" && !isExpired(d, deps.now) && d.approverMappingId === mappingId && digestOnFor(p, d.customerId);
  } catch {
    return false;
  }
}

/** Customer rows: only while an approved draft for that customer and day lists this user, number and exact text. */
export async function digestRowApproved(
  drafts: Pick<DraftStore, "findApproved">, row: { recipientPhone: string; text: string | null }, parts: { customerId: string; userId: string; day: string },
): Promise<boolean> {
  try {
    const d = await drafts.findApproved(parts.customerId, parts.day);
    return !!d && d.status === "approved" && !!row.text &&
      d.recipients.some((r) => r.userId === parts.userId && r.phoneE164 === row.recipientPhone && r.text === row.text);
  } catch {
    return false;
  }
}

// ---------- deciding ----------

/** "YES K7QD" / "SKIP K7QD" (any case, spaces around). Nothing else is a command. */
export function parseApprovalCommand(text: string): { action: "approve" | "skip"; code: string } | null {
  const m = /^\s*(yes|skip)\s+([a-z0-9]{4})\s*[.!]?\s*$/i.exec(text);
  if (!m) return null;
  const code = m[2].toUpperCase();
  if ([...code].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return { action: m[1].toLowerCase() === "yes" ? "approve" : "skip", code };
}

export type DecideResult =
  | { ok: true; status: "approved"; queued: number }
  | { ok: true; status: "skipped" }
  | { ok: false; reason: "not_found" | "already_decided" | "expired" | "switched_off" };

export interface ApprovalDeps {
  drafts: DraftStore;
  policy: () => DigestPolicy;
  insert: (row: NewOutbox) => Promise<void>;
  now?: () => Date;
}

export function createApprovalService(deps: ApprovalDeps) {
  const now = () => (deps.now ?? (() => new Date()))();

  async function decide(draftId: string, action: "approve" | "skip", meta: { via: "whatsapp" | "tracker"; userId: string | null }): Promise<DecideResult> {
    if (!ID.test(draftId)) return { ok: false, reason: "not_found" };
    const d = await deps.drafts.findById(draftId);
    if (!d) return { ok: false, reason: "not_found" };
    if (d.status !== "pending") return { ok: false, reason: "already_decided" };
    const t = now();
    if (action === "skip") {
      return (await deps.drafts.decide(d.id, "skipped", { ...meta, at: t })) ? { ok: true, status: "skipped" } : { ok: false, reason: "already_decided" };
    }
    if (isExpired(d, t)) return { ok: false, reason: "expired" };
    if (!digestOnFor(deps.policy(), d.customerId)) return { ok: false, reason: "switched_off" };
    if (!(await deps.drafts.decide(d.id, "approved", { ...meta, at: t }))) return { ok: false, reason: "already_decided" };
    let queued = 0;
    for (const r of d.recipients) {
      if (!ID.test(r.userId) || !r.text.trim()) continue;
      await deps.insert({
        inboundId: "digest:" + d.customerId + ":" + r.userId + ":" + d.day, mappingId: "digest:" + r.userId, waGroup: DIGEST_GROUP,
        recipientPhone: r.phoneE164, recipientLid: null, text: r.text, expiresAt: d.expiresAt,
      });
      queued++;
    }
    return { ok: true, status: "approved", queued };
  }

  /** Tracker edit: replace recipients' texts (only while pending). Unknown users are ignored; empty texts refused. */
  async function edit(draftId: string, texts: { userId: string; text: string }[]): Promise<{ ok: true; draft: DigestDraft } | { ok: false; reason: "not_found" | "already_decided" | "expired" | "invalid" }> {
    const d = ID.test(draftId) ? await deps.drafts.findById(draftId) : null;
    if (!d) return { ok: false, reason: "not_found" };
    if (d.status !== "pending") return { ok: false, reason: "already_decided" };
    if (isExpired(d, now())) return { ok: false, reason: "expired" };
    const byUser = new Map(texts.map((t) => [t.userId, typeof t.text === "string" ? t.text.replace(/\r\n/g, "\n").trim() : ""]));
    for (const v of byUser.values()) if (!v || v.length > MAX_RECIPIENT_TEXT) return { ok: false, reason: "invalid" };
    const recipients = d.recipients.map((r) => (byUser.has(r.userId) ? { ...r, text: byUser.get(r.userId)! } : r));
    if (!(await deps.drafts.setRecipients(d.id, recipients))) return { ok: false, reason: "already_decided" };
    return { ok: true, draft: { ...d, recipients } };
  }

  /** WhatsApp YES/SKIP from the approver. Returns the answer to send back to the approver. */
  async function handleCommand(ctx: { mapping: MappingRow; text: string }): Promise<string> {
    const cmd = parseApprovalCommand(ctx.text);
    if (!cmd) return "";
    const d = await deps.drafts.findByCode(istDayKey(now()), cmd.code);
    if (!d || d.approverMappingId !== ctx.mapping.id) return "I couldn't find a summary with code " + cmd.code + " for today.";
    const r = await decide(d.id, cmd.action, { via: "whatsapp", userId: ctx.mapping.userId });
    if (r.ok && r.status === "approved") return "Sent. " + d.customerName.slice(0, 80) + "'s update is going to " + r.queued + (r.queued === 1 ? " person." : " people.");
    if (r.ok) return "Skipped. Nothing will be sent to " + d.customerName.slice(0, 80) + " today.";
    if (r.reason === "already_decided") return "That summary was already " + ((await deps.drafts.findById(d.id))?.status ?? "decided") + ".";
    if (r.reason === "expired") return "That summary has expired, so nothing was sent.";
    return "The daily summary is switched off for " + d.customerName.slice(0, 80) + ", so nothing was sent.";
  }

  return { decide, edit, handleCommand };
}
export type ApprovalService = ReturnType<typeof createApprovalService>;
