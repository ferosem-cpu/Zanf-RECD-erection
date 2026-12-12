/** Production wiring for the daily customer WhatsApp summary (services/customerWaDigest.ts). */
import { prisma } from "../lib/prisma";
import { Prisma } from "@prisma/client";
import { createDigestRunner, istDayKey, parseDigestPolicy, type DigestCustomerData, type DigestEvent } from "./customerWaDigest";
import { createApprovalService, isApprover, type DigestDraft, type DraftRecipient, type DraftStore } from "./customerWaDigestApproval";
import { adminBase, portalBase } from "./portalMail";
import { createCustomerWaDigestDraftsRouter } from "../routes/customerWaDigestDrafts";
import { prismaSenderStore } from "./whatsappMappingStore";
import type { NewOutbox, OtpUserLoader } from "./whatsappBridge";

/** Env is read on every call, so switching it off also stops rows already queued (checked again at poll and claim). */
export const digestPolicyNow = () => parseDigestPolicy(process.env);

const eventSelect = {
  siteId: true, stageDefinitionId: true, postponedTo: true, createdAt: true,
  stageDefinition: { select: { label: true, sequenceOrder: true } },
  statusOption: { select: { key: true, label: true } },
} as const;
type EventRow = { siteId: string; stageDefinitionId: string; postponedTo: Date | null; createdAt: Date; stageDefinition: { label: string; sequenceOrder: number }; statusOption: { key: string; label: string } };
const toEvent = (e: EventRow): DigestEvent => ({
  siteId: e.siteId, stageId: e.stageDefinitionId, stageLabel: e.stageDefinition.label, stageSeq: e.stageDefinition.sequenceOrder,
  statusKey: e.statusOption.key, statusLabel: e.statusOption.label, postponedTo: e.postponedTo ? e.postponedTo.toISOString().slice(0, 10) : null, createdAt: e.createdAt,
});

export async function loadDigestCustomer(customerId: string, from: Date, to: Date): Promise<DigestCustomerData | null> {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { name: true } });
  if (!customer) return null;
  const sites = await prisma.site.findMany({
    where: { order: { customerId } },
    select: { id: true, companyName: true, customerLocationId: true, order: { select: { orderNumber: true } } },
  });
  const ids = sites.map((s) => s.id);
  const inWindow = ids.length
    ? (await prisma.siteStageEvent.findMany({ where: { siteId: { in: ids }, createdAt: { gte: from, lt: to } }, select: eventSelect, orderBy: { createdAt: "asc" } })).map(toEvent)
    : [];
  const priorLatest: DigestEvent[] = [];
  const keys = new Map<string, { siteId: string; stageId: string }>();
  for (const e of inWindow) keys.set(e.siteId + "|" + e.stageId, { siteId: e.siteId, stageId: e.stageId });
  for (const k of keys.values()) {
    const before = await prisma.siteStageEvent.findFirst({
      where: { siteId: k.siteId, stageDefinitionId: k.stageId, createdAt: { lt: from } }, select: eventSelect, orderBy: { createdAt: "desc" },
    });
    if (before) priorLatest.push(toEvent(before));
  }
  return {
    customerName: customer.name,
    sites: sites.map((s) => ({ id: s.id, name: s.companyName?.trim() || s.order.orderNumber, orderNumber: s.order.orderNumber, locationId: s.customerLocationId })),
    inWindow, priorLatest,
  };
}

// ---------- drafts ----------

type DraftRow = Awaited<ReturnType<typeof prisma.customerWaDigestDraft.findFirstOrThrow>>;
const recipientsOf = (v: unknown): DraftRecipient[] =>
  Array.isArray(v)
    ? v.filter((r): r is DraftRecipient => !!r && typeof r === "object" && ["userId", "name", "scope", "phoneE164", "text"].every((k) => typeof (r as Record<string, unknown>)[k] === "string"))
    : [];
const toDraft = (r: DraftRow): DigestDraft => ({
  id: r.id, customerId: r.customerId, customerName: r.customerName, day: r.day, code: r.code,
  status: r.status === "approved" || r.status === "skipped" ? r.status : "pending",
  approverPhone: r.approverPhone, approverMappingId: r.approverMappingId, recipients: recipientsOf(r.recipients), expiresAt: r.expiresAt,
  decidedAt: r.decidedAt, decidedVia: r.decidedVia === "whatsapp" || r.decidedVia === "tracker" ? r.decidedVia : null,
  decidedByUserId: r.decidedByUserId, createdAt: r.createdAt,
});

export const prismaDraftStore: DraftStore = {
  async create(d) {
    const existing = await prisma.customerWaDigestDraft.findUnique({ where: { customerId_day: { customerId: d.customerId, day: d.day } } });
    if (existing) return { draft: toDraft(existing), created: false };
    try {
      const row = await prisma.customerWaDigestDraft.create({ data: { ...d, recipients: d.recipients as unknown as Prisma.InputJsonValue } });
      return { draft: toDraft(row), created: true };
    } catch (err) {
      // Lost a race on (customerId, day): return the winner. A code clash on (day, code) surfaces as an error and the
      // next run retries with a new code.
      const again = await prisma.customerWaDigestDraft.findUnique({ where: { customerId_day: { customerId: d.customerId, day: d.day } } });
      if (again) return { draft: toDraft(again), created: false };
      throw err;
    }
  },
  findById: async (id) => { const r = await prisma.customerWaDigestDraft.findUnique({ where: { id } }); return r ? toDraft(r) : null; },
  findByCode: async (day, code) => { const r = await prisma.customerWaDigestDraft.findUnique({ where: { day_code: { day, code } } }); return r ? toDraft(r) : null; },
  findApproved: async (customerId, day) => {
    const r = await prisma.customerWaDigestDraft.findFirst({ where: { customerId, day, status: "approved" } });
    return r ? toDraft(r) : null;
  },
  listRecent: async (sinceDay) => (await prisma.customerWaDigestDraft.findMany({ where: { day: { gte: sinceDay } }, orderBy: { createdAt: "desc" }, take: 50 })).map(toDraft),
  setRecipients: async (id, recipients) =>
    (await prisma.customerWaDigestDraft.updateMany({ where: { id, status: "pending" }, data: { recipients: recipients as unknown as Prisma.InputJsonValue } })).count === 1,
  decide: async (id, status, meta) =>
    (await prisma.customerWaDigestDraft.updateMany({ where: { id, status: "pending" }, data: { status, decidedAt: meta.at, decidedVia: meta.via, decidedByUserId: meta.userId } })).count === 1,
};

const insertOutbox = async (row: NewOutbox) => { await prisma.whatsappOutbox.createMany({ data: [row], skipDuplicates: true }); };

/** The approver's mapping on that number, only for an active Super Admin with an enabled, unpaused mapping. */
async function findApprover(phoneE164: string): Promise<{ mappingId: string; phoneE164: string } | null> {
  const found = await prismaSenderStore.findByPhone(phoneE164);
  if (found.length !== 1) return null;
  const m = found[0];
  const u = await prismaSenderStore.loadUser(m.userId);
  return isApprover(m, u, digestPolicyNow()) ? { mappingId: m.id, phoneE164: m.phoneE164 } : null;
}

export const digestApprovalService = createApprovalService({ drafts: prismaDraftStore, policy: digestPolicyNow, insert: insertOutbox });

/** IST day key `days` days ago, for the tracker list. */
export const sinceDayKey = (days: number, now = new Date()) => istDayKey(new Date(now.getTime() - days * 86_400_000));

export function createProdDigestRunner(loadUser: OtpUserLoader) {
  return createDigestRunner({
    policy: digestPolicyNow,
    loadCustomer: loadDigestCustomer,
    portalUsers: async (customerId) =>
      (await prisma.user.findMany({
        where: { customerId, isActive: true, role: { key: "customer" } },
        select: { id: true, name: true, customerLocationId: true, customerLocation: { select: { name: true } } }, orderBy: { createdAt: "asc" },
      })).map((u) => ({ id: u.id, name: u.name, locationId: u.customerLocationId, locationName: u.customerLocation?.name ?? null })),
    loadUser,
    approver: findApprover,
    drafts: prismaDraftStore,
    insert: insertOutbox,
    portalBase: portalBase(),
    trackerBase: adminBase(),
  });
}

/** Tracker routes for the drafts (mounted at /whatsapp/digests). */
export const customerWaDigestDraftsRouter = createCustomerWaDigestDraftsRouter({ drafts: prismaDraftStore, approval: digestApprovalService, sinceDay: () => sinceDayKey(7) });
