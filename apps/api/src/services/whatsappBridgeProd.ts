/** Production wiring for the WhatsApp bridge routes (Prisma stores, real assistant runner). */
import crypto from "node:crypto";
import { prisma } from "../lib/prisma";
import { runAgentTurn } from "../agent/llm";
import { AgentDeadline } from "../agent/timeouts";
import { buildAgentSystemPrompt } from "../agent/systemPrompt";
import { isoDateIST } from "../agent/istDates";
import { sanitizeAssistantText, sanitizeHistory } from "../agent/assistantText";
import { openWhatsappTurn } from "../agent/whatsapp/turn";
import { loadAllowlistCandidates, prismaSenderStore } from "./whatsappMappingStore";
import { buildAllowlist } from "./whatsappAllowlist";
import { prismaBridgeStore } from "./whatsappBridgeStore";
import { prismaNonceStore } from "./whatsappBridgeNonceStore";
import { createBridgeService, WHATSAPP_PROMPT_ADDENDUM } from "./whatsappBridge";
import { createWhatsappBridgeRouter } from "../routes/whatsappBridge";
import { runInBackground } from "../lib/backgroundTask";
import { normalisePhone } from "./portalDomain";
import { createVendorWaOtpQueue, createWaOtpQueue, type WaOtpStore } from "./portalWaOtp";
import { parseVendorWaPolicy, vendorWaAllowed } from "./vendorWaPolicy";
import { isVendorAccessBlocked } from "../lib/authPolicy";
import type { OtpUserLoader } from "./whatsappBridge";

/** Sign-in code recipient, from the database row only. */
export const loadOtpUser: OtpUserLoader = async (userId) => {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, customerId: true, customerLocationId: true, customerLocation: { select: { active: true } }, phone: true, role: { select: { key: true } }, vendorId: true, vendor: { select: { status: true } } } });
  return u ? { isActive: u.isActive && (!u.customerLocationId || !!u.customerLocation?.active), roleKey: u.role.key, customerId: u.customerId, phoneE164: normalisePhone(u.phone ?? ""), vendorId: u.vendorId, vendorBlocked: isVendorAccessBlocked(u) } : null;
};
export const prismaWaOtpStore: WaOtpStore = {
  countOtp: (since, phone) => prisma.whatsappOutbox.count({ where: { waGroup: "otp", createdAt: { gt: since }, ...(phone ? { recipientPhone: phone } : {}) } }),
  insert: async (row) => { await prisma.whatsappOutbox.createMany({ data: [row], skipDuplicates: true }); },
};
export const queueWaOtp = createWaOtpQueue({ store: prismaWaOtpStore, loadUser: loadOtpUser });
/** Env is read on every call, so a change applies to the next request and the next claim. */
export const vendorWaPolicy = () => parseVendorWaPolicy(process.env, normalisePhone);
const vendorWaAllowedNow = (phoneE164: string) => vendorWaAllowed(vendorWaPolicy(), phoneE164);
export const queueVendorWaOtp = createVendorWaOtpQueue({ store: prismaWaOtpStore, loadUser: loadOtpUser, allowed: vendorWaAllowedNow });

/** WhatsApp turn prompt: the in-app prompt (already dated) + WhatsApp addendum + an explicit
 * IST date line at the end, so "today" questions on WhatsApp never fall back to a guessed date. */
export async function buildWhatsappSystemPrompt(now: Date = new Date(), isCustomer = false): Promise<string> {
  const company = await prisma.companySettings.findUnique({ where: { id: "singleton" } });
  const today = isoDateIST(now);
  return buildAgentSystemPrompt(isCustomer, company?.agentCustomInstructions) + WHATSAPP_PROMPT_ADDENDUM +
    `\n\nToday's date (IST, Asia/Kolkata) is ${today}. For "today"/"tomorrow" questions use this date.`;
}

export const whatsappBridgeService = createBridgeService({
  store: prismaBridgeStore,
  senders: prismaSenderStore,
  otpUser: loadOtpUser,
  vendorWaAllowed: vendorWaAllowedNow,
  openTurn: openWhatsappTurn,
  runTurn: runAgentTurn,
  buildSystemPrompt: ({ group }) => buildWhatsappSystemPrompt(new Date(), group === "customer"),
  sanitizeReply: (t) => sanitizeAssistantText(t),
  sanitizeHistory: (m) => sanitizeHistory(m),
  newDeadline: () => new AgentDeadline(),
  now: () => new Date(),
  newToken: () => crypto.randomUUID(),
});

export const whatsappBridgeRouter = createWhatsappBridgeRouter({
  nonces: prismaNonceStore,
  service: whatsappBridgeService,
  background: runInBackground,
  allowlist: async () => buildAllowlist(await loadAllowlistCandidates()),
});
