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
import { createJobNoticeQueue, type JobNoticeData, type JobNoticeRecd } from "./vendorJobWhatsapp";
import { createProdDigestRunner, digestApprovalService, digestPolicyNow, prismaDraftStore } from "./customerWaDigestProd";
import { createCustomerWaDigestCronRouter } from "../routes/customerWaDigestCron";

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

const jobForNotice = (workOrderId: string) => prisma.workOrder.findUnique({ where: { id: workOrderId }, select: { vendorId: true, status: true } });
const num = (d: unknown): number | null => (d === null || d === undefined ? null : Number(d));
const productSel = { select: { id: true, name: true, model: true, ratingSpec: true, capacityKva: true } } as const;

async function loadJobNotice(workOrderId: string): Promise<JobNoticeData | null> {
  const w = await prisma.workOrder.findUnique({
    where: { id: workOrderId },
    select: {
      id: true, vendorId: true, status: true, workOrderNumber: true, title: true, dueDate: true, scheduledDate: true, vendor: { select: { name: true } },
      site: { select: { companyName: true, address: true, addressParts: true, gpsLat: true, gpsLng: true, dgCapacityKva: true, dgModel: true,
        contacts: { select: { name: true, role: true, phone: true }, orderBy: { createdAt: "asc" } },
        order: { select: { orderNumber: true, quantity: true, product: productSel, lineItems: { select: { quantity: true, product: productSel } } } } } },
    },
  });
  if (!w?.vendorId) return null;
  const s = w.site;
  const parts = s.addressParts && typeof s.addressParts === "object" ? Object.values(s.addressParts as Record<string, unknown>).filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];
  const recds = new Map<string, JobNoticeRecd>();
  const add = (p: { id: string; name: string; model: string; ratingSpec: string | null; capacityKva: unknown }, qty: number) => {
    const r = recds.get(p.id) ?? { name: p.name, model: p.model, ratingSpec: p.ratingSpec, kva: num(p.capacityKva), qty: 0 };
    r.qty += qty; recds.set(p.id, r);
  };
  add(s.order.product, s.order.quantity);
  for (const li of s.order.lineItems) add(li.product, li.quantity);
  return {
    workOrderId: w.id, vendorId: w.vendorId, status: w.status, vendorName: w.vendor?.name ?? "your company",
    workOrderNumber: w.workOrderNumber, title: w.title, dueDate: w.dueDate, scheduledDate: w.scheduledDate,
    orderNumber: s.order.orderNumber, siteName: s.companyName, address: s.address?.trim() || parts.join(", ") || null,
    mapUrl: s.gpsLat !== null && s.gpsLng !== null ? "https://maps.google.com/?q=" + num(s.gpsLat) + "," + num(s.gpsLng) : null,
    dgKva: num(s.dgCapacityKva), dgModel: s.dgModel, contacts: s.contacts, recds: [...recds.values()].filter((r) => r.qty > 0),
  };
}

const queueJobNoticeRaw = createJobNoticeQueue({
  loadJob: loadJobNotice,
  vendorUserIds: async (vendorId) => (await prisma.user.findMany({ where: { vendorId, isActive: true }, select: { id: true }, orderBy: { createdAt: "asc" } })).map((u) => u.id),
  loadUser: loadOtpUser,
  allowed: vendorWaAllowedNow,
  insert: async (row) => { await prisma.whatsappOutbox.createMany({ data: [row], skipDuplicates: true }); },
  vendorBase: process.env.VENDOR_PORTAL_URL || "https://vendor.zanf.org",
});
/** Best effort: queue the "new job" WhatsApp to the job's vendor engineers. Never throws; logs no number or text. */
export async function queueVendorJobNotice(workOrderId: string): Promise<number> {
  try { return (await queueJobNoticeRaw(workOrderId)).queued; }
  catch (err) { console.error("[vendor-wa] job notice not queued", err instanceof Error ? err.name : "error"); return 0; }
}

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
  jobForNotice,
  digestPolicy: digestPolicyNow,
  digestDrafts: prismaDraftStore,
  digestApproval: digestApprovalService,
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

/** Daily customer site summary: queued by the Vercel cron, sent by the bridge only while the env switch allows it. */
export const runCustomerWaDigest = createProdDigestRunner(loadOtpUser);
export const customerWaDigestCronRouter = createCustomerWaDigestCronRouter({ secret: () => process.env.CRON_SECRET, run: () => runCustomerWaDigest() });
