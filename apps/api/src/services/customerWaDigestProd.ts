/** Production wiring for the daily customer WhatsApp summary (services/customerWaDigest.ts). */
import { prisma } from "../lib/prisma";
import { createDigestRunner, parseDigestPolicy, type DigestCustomerData, type DigestEvent } from "./customerWaDigest";
import { portalBase } from "./portalMail";
import type { OtpUserLoader } from "./whatsappBridge";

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

export function createProdDigestRunner(loadUser: OtpUserLoader) {
  return createDigestRunner({
    policy: digestPolicyNow,
    loadCustomer: loadDigestCustomer,
    portalUsers: async (customerId) =>
      (await prisma.user.findMany({ where: { customerId, isActive: true, role: { key: "customer" } }, select: { id: true, customerLocationId: true }, orderBy: { createdAt: "asc" } }))
        .map((u) => ({ id: u.id, locationId: u.customerLocationId })),
    loadUser,
    insert: async (row) => { await prisma.whatsappOutbox.createMany({ data: [row], skipDuplicates: true }); },
    portalBase: portalBase(),
  });
}
