/** Queue a portal or vendor sign-in code for delivery by the existing WhatsApp bridge (WhatsappOutbox, kind "otp").
 * The recipient number always comes from the user's database row, never from the request. Nothing here logs a code, a text or a number. */
import crypto from "node:crypto";
import { z } from "zod";
import { OTP_GROUP, OTP_TTL_MS, type NewOutbox, type OtpUserLoader } from "./whatsappBridge";

export const PER_PHONE_MAX = 3;
export const PER_PHONE_WINDOW_MS = 15 * 60_000;
export const GLOBAL_MAX = 60;
export const GLOBAL_WINDOW_MS = 60 * 60_000;
/** Same (user, code) inside one bucket is the same request: queued once. */
export const IDEMPOTENCY_BUCKET_MS = 10 * 60_000;

export const waOtpBodySchema = z.object({ userId: z.string().min(1).max(60), code: z.string().regex(/^\d{6}$/) }).strict();

export const waOtpText = (code: string) => "Your Zan-F portal sign-in code is " + code + ". It expires in 5 minutes. Do not share it.";

export interface WaOtpStore {
  /** Number of sign-in code rows created since `since` (for one phone, or all when phone is omitted). */
  countOtp(since: Date, phoneE164?: string): Promise<number>;
  /** Inserts unless the inboundId already exists. */
  insert(row: NewOutbox): Promise<void>;
}
export interface WaOtpDeps { store: WaOtpStore; loadUser: OtpUserLoader; now?: () => Date; key?: () => string }

export type QueueResult = { queued: true } | { queued: false; reason: "not_eligible" | "rate_limited" | "global_limit" };

/** The shared half of both queues: the limits (counted over every otp row) and the marker row. */
async function enqueue(deps: WaOtpDeps, row: { userId: string; code: string; phoneE164: string; text: string; expiresAt: (now: Date) => Date }): Promise<QueueResult> {
  const t = (deps.now ?? (() => new Date()))();
  const key = deps.key ?? (() => process.env.JWT_SECRET ?? "");
  if ((await deps.store.countOtp(new Date(t.getTime() - GLOBAL_WINDOW_MS))) >= GLOBAL_MAX) return { queued: false, reason: "global_limit" };
  if ((await deps.store.countOtp(new Date(t.getTime() - PER_PHONE_WINDOW_MS), row.phoneE164)) >= PER_PHONE_MAX) return { queued: false, reason: "rate_limited" };
  const bucket = Math.floor(t.getTime() / IDEMPOTENCY_BUCKET_MS);
  const id = crypto.createHmac("sha256", key()).update(row.userId + "|" + row.code + "|" + bucket).digest("hex").slice(0, 32);
  await deps.store.insert({
    inboundId: "otp:" + id, mappingId: "otp:" + row.userId, waGroup: OTP_GROUP, recipientPhone: row.phoneE164, recipientLid: null,
    text: row.text, expiresAt: row.expiresAt(t),
  });
  return { queued: true };
}

/** Customer-portal codes: customers only. */
export function createWaOtpQueue(deps: WaOtpDeps) {
  return async function queueWaOtp(input: { userId: string; code: string }): Promise<QueueResult> {
    const u = await deps.loadUser(input.userId);
    if (!u || !u.isActive || u.roleKey !== "customer" || !u.customerId || !u.phoneE164) return { queued: false, reason: "not_eligible" };
    return enqueue(deps, { userId: input.userId, code: input.code, phoneE164: u.phoneE164, text: waOtpText(input.code), expiresAt: (t) => new Date(t.getTime() + OTP_TTL_MS) });
  };
}

/** A vendor code lives as long as its OtpCode row: 10 minutes. The text says so. */
export const VENDOR_OTP_TTL_MS = 10 * 60_000;
export const vendorWaOtpText = (code: string) => "Your Zan-F vendor sign-in code is " + code + ". It expires in 10 minutes. Do not share it.";

/** vendor.zanf.org codes: active engineers of an approved vendor whose number the policy allows. */
export function createVendorWaOtpQueue(deps: WaOtpDeps & { allowed: (phoneE164: string) => boolean }) {
  return async function queueVendorWaOtp(input: { userId: string; code: string; expiresAt: Date }): Promise<QueueResult> {
    const u = await deps.loadUser(input.userId);
    if (!u || !u.isActive || u.roleKey !== "erection_engineer" || !u.vendorId || u.customerId || u.vendorBlocked !== false || !u.phoneE164 || !deps.allowed(u.phoneE164)) {
      return { queued: false, reason: "not_eligible" };
    }
    return enqueue(deps, {
      userId: input.userId, code: input.code, phoneE164: u.phoneE164, text: vendorWaOtpText(input.code),
      expiresAt: (t) => new Date(Math.min(input.expiresAt.getTime(), t.getTime() + VENDOR_OTP_TTL_MS)),
    });
  };
}
