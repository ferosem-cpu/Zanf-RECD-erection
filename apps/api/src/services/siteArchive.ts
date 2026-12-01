/**
 * Site archive (Dec 2026). A site that is finished (Commissioned or Customer sign-off marked Done)
 * can be archived: it disappears from the Sites list and is shown only under "Archived".
 * Payment is shown as a guide for finance roles, not enforced, because older invoices are not
 * always linked to an order.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { STAGE_KEY } from "@recd/shared";
import { DONE_STATUS_KEY } from "./siteStage";

export const FINISHED_STAGE_KEYS: string[] = [STAGE_KEY.COMMISSIONED, STAGE_KEY.CUSTOMER_SIGNOFF];

/** Latest status per stage (events newest first) -> is any finished stage Done? */
export function isFinished(eventsNewestFirst: { stageKey: string; statusKey: string }[]): boolean {
  const seen = new Set<string>();
  for (const e of eventsNewestFirst) {
    if (seen.has(e.stageKey)) continue;
    seen.add(e.stageKey);
    if (FINISHED_STAGE_KEYS.includes(e.stageKey) && e.statusKey === DONE_STATUS_KEY) return true;
  }
  return false;
}

export type PaymentSummary = { taxInvoices: number; paid: number; unpaid: number; state: "paid" | "unpaid" | "no_invoice" };

/** Tax invoices on the order, excluding drafts and cancelled ones. Proformas never count. */
export function summarisePayment(invoices: { docType: string; status: string }[]): PaymentSummary {
  const live = invoices.filter((i) => i.docType === "tax_invoice" && i.status !== "draft" && i.status !== "cancelled");
  const paid = live.filter((i) => i.status === "paid").length;
  const unpaid = live.length - paid;
  return { taxInvoices: live.length, paid, unpaid, state: live.length === 0 ? "no_invoice" : unpaid === 0 ? "paid" : "unpaid" };
}

type Db = PrismaClient | Prisma.TransactionClient;

export async function siteFinished(db: Db, siteId: string): Promise<boolean> {
  const events = await db.siteStageEvent.findMany({
    where: { siteId, stageDefinition: { key: { in: FINISHED_STAGE_KEYS } } },
    orderBy: { createdAt: "desc" },
    select: { stageDefinition: { select: { key: true } }, statusOption: { select: { key: true } } },
  });
  return isFinished(events.map((e) => ({ stageKey: e.stageDefinition.key, statusKey: e.statusOption.key })));
}

export async function orderPayment(db: Db, orderId: string): Promise<PaymentSummary> {
  const invoices = await db.invoice.findMany({ where: { orderId }, select: { docType: true, status: true } });
  return summarisePayment(invoices);
}
