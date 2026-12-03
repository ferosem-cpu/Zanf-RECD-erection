/**
 * vendor.zanf.org sign-in code over WhatsApp, mounted at /auth (docs/VENDOR_PORTAL.md).
 *   POST /wa-otp/request {phone} | {email}        always the same body, whatever happens
 *   POST /wa-otp/verify  {phone|email, code}      same token shape as /email-otp/verify
 * Vendor engineers only. The recipient is always the number stored on the user's row. The code is an ordinary
 * OtpCode, so verify accepts it whichever channel carried it. Nothing here logs a code, number, e-mail or text.
 */
import { randomInt } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { requestVendorWaOtpSchema, ROLE_KEY, verifyVendorWaOtpSchema } from "@recd/shared";
import { signToken } from "../lib/jwt";
import { isVendorAccessBlocked } from "../lib/authPolicy";
import { findEmailOtpEligibleUser } from "../services/emailOtpEligible";
import { consumeOtp } from "../services/otpVerify";
import { VENDOR_OTP_TTL_MS, type QueueResult } from "../services/portalWaOtp";
import { vendorWaAllowed, type NormalisePhone, type VendorWaPolicy } from "../services/vendorWaPolicy";

export const WA_SENT_MESSAGE = "If that number is registered, a code is on its way on WhatsApp.";
const BAD_REQUEST = "Enter your registered mobile number or e-mail";
const BAD_CODE = "Invalid or expired code";

export interface VendorWaLoginDeps {
  db: any;
  /** The same per-IP limiter instance as the other sign-in routes. */
  limiter: RequestHandler;
  normalise: NormalisePhone;
  policy: () => VendorWaPolicy;
  queue: (input: { userId: string; code: string; expiresAt: Date }) => Promise<QueueResult>;
}

export function createVendorWaLoginRouter(deps: VendorWaLoginDeps): Router {
  const { db, normalise } = deps;
  const router = Router();

  const isVendorEngineer = (u: any) =>
    !!u && u.isActive && !!u.vendorId && !u.customerId && u.role?.key === ROLE_KEY.ERECTION_ENGINEER && !isVendorAccessBlocked(u);

  /** The one vendor engineer this identifier means, or null. */
  async function resolve(ident: { phone: string } | { email: string }): Promise<any | null> {
    if ("email" in ident) {
      const user = await findEmailOtpEligibleUser(db, ident.email);
      return isVendorEngineer(user) ? user : null;
    }
    const target = normalise(ident.phone);
    if (!target) return null;
    // Stored numbers are free text, so every one is normalised here rather than matched in SQL.
    const rows = await db.user.findMany({ where: { phone: { not: null } }, include: { role: true, vendor: true } });
    const holders = rows.filter((u: any) => normalise(u.phone ?? "") === target);
    // A number also held by a customer or staff login, or by two active vendor users, is not guessed at.
    if (holders.some((u: any) => !u.vendorId)) return null;
    const active = holders.filter((u: any) => u.isActive);
    return active.length === 1 && isVendorEngineer(active[0]) ? active[0] : null;
  }

  async function sendCode(ident: { phone: string } | { email: string }): Promise<void> {
    const user = await resolve(ident);
    if (!user) return;
    const recipient = normalise(user.phone ?? "");
    if (!recipient || !vendorWaAllowed(deps.policy(), recipient)) return;
    const code = String(randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + VENDOR_OTP_TTL_MS);
    const row = await db.otpCode.create({ data: { userId: user.id, code, expiresAt } });
    let queued = false;
    try {
      queued = (await deps.queue({ userId: user.id, code, expiresAt })).queued;
    } finally {
      // A code that will never be delivered must not stay live.
      if (!queued) await db.otpCode.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } });
    }
  }

  router.post("/wa-otp/request", deps.limiter, async (req, res) => {
    const parsed = requestVendorWaOtpSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: BAD_REQUEST });
    try {
      await sendCode(parsed.data);
    } catch (err) {
      // Name only: the message could carry a number or a code.
      console.error("vendor WhatsApp code request failed", err instanceof Error ? err.name : "error");
    }
    res.json({ ok: true, message: WA_SENT_MESSAGE });
  });

  router.post("/wa-otp/verify", deps.limiter, async (req, res) => {
    const parsed = verifyVendorWaOtpSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: BAD_REQUEST + " and the 6-digit code" });
    try {
      const user = await resolve(parsed.data);
      // Single use, with a cap on wrong guesses (services/otpVerify.ts).
      if (!user || !(await consumeOtp(db, user.id, parsed.data.code))) return void res.status(401).json({ error: BAD_CODE });
      const token = signToken({ userId: user.id, roleKey: user.role.key, customerId: user.customerId });
      res.json({ token, user: { id: user.id, name: user.name, role: user.role.key, customerId: user.customerId, vendorId: user.vendorId } });
    } catch (err) {
      console.error("vendor WhatsApp code verify failed", err instanceof Error ? err.name : "error");
      res.status(500).json({ error: "Internal server error" });
    }
  });

  return router;
}
