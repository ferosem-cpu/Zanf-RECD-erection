/**
 * Auto sign-off + archive when a site is fully paid (Ferose, 1 Dec 2026).
 *
 * Rule: once every issued tax invoice on a site's order is Paid (balance 0) AND the site's work is
 * finished (Commissioned, or Customer sign-off, latest status Done), the site gets a
 * "Customer sign-off - Done" update (if it does not already have one) and is archived.
 * - Proformas never count (they are settled through the tax invoice they were converted to).
 * - A site that is paid but not yet commissioned is left alone; it closes when Commissioned is
 *   marked Done (the stage-update paths call closeSiteIfPaid too).
 * - Best effort: runs after the payment / stage update has committed; a failure here is logged and
 *   never undoes or fails the payment.
 */
import type { PrismaClient } from "@prisma/client";
import { STAGE_KEY } from "@recd/shared";
import { orderPayment, siteFinished } from "./siteArchive";
import { DONE_STATUS_KEY, recordStageEvent } from "./siteStage";

export type CloseOutcome = "closed" | "archived_only" | "not_paid" | "not_finished" | "already_archived" | "no_site";

/** Pure decision, unit tested. */
export function decideClose(args: {
  archived: boolean;
  paymentState: "paid" | "unpaid" | "no_invoice";
  finished: boolean;
  signoffDone: boolean;
}): CloseOutcome {
  if (args.archived) return "already_archived";
  if (args.paymentState !== "paid") return "not_paid";
  if (!args.finished) return "not_finished";
  return args.signoffDone ? "archived_only" : "closed";
}

export async function closeSiteIfPaid(db: PrismaClient, siteId: string, userId: string): Promise<CloseOutcome> {
  const site = await db.site.findUnique({ where: { id: siteId }, select: { id: true, orderId: true, archivedAt: true } });
  if (!site) return "no_site";
  if (site.archivedAt) return "already_archived";

  const [payment, finished, signoffStage, doneStatus] = await Promise.all([
    orderPayment(db, site.orderId),
    siteFinished(db, site.id),
    db.stageDefinition.findFirst({ where: { key: STAGE_KEY.CUSTOMER_SIGNOFF }, select: { id: true } }),
    db.statusOption.findFirst({ where: { key: DONE_STATUS_KEY, domain: "site_stage" }, select: { id: true } }),
  ]);
  const latestSignoff = signoffStage
    ? await db.siteStageEvent.findFirst({
        where: { siteId: site.id, stageDefinitionId: signoffStage.id },
        orderBy: { createdAt: "desc" },
        select: { statusOption: { select: { key: true } } },
      })
    : null;

  const outcome = decideClose({
    archived: false,
    paymentState: payment.state,
    finished,
    signoffDone: latestSignoff?.statusOption.key === DONE_STATUS_KEY,
  });
  if (outcome !== "closed" && outcome !== "archived_only") return outcome;

  if (outcome === "closed") {
    if (!signoffStage || !doneStatus) return "not_finished"; // stage/status rows missing: do nothing
    const invoices = await db.invoice.findMany({
      where: { orderId: site.orderId, docType: "tax_invoice", status: "paid" },
      select: { invoiceNumber: true },
      orderBy: { invoiceNumber: "asc" },
    });
    const nums = invoices.map((i) => i.invoiceNumber).filter(Boolean).join(", ");
    const r = await recordStageEvent(db, {
      siteId: site.id,
      stageDefinitionId: signoffStage.id,
      statusOptionId: doneStatus.id,
      comment: `Payment received in full${nums ? ` (${nums})` : ""}. Signed off and archived automatically.`,
      userId,
    });
    if (!r.ok) return "not_finished";
  }
  await db.site.updateMany({
    where: { id: site.id, archivedAt: null },
    data: { archivedAt: new Date(), archivedById: userId },
  });
  return outcome;
}

/**
 * Archive the proformas that were converted to these tax invoices once the tax invoice is fully
 * paid (Ferose, 1 Dec 2026: "the corresponding PI should get into archive"). Returns the count.
 */
export async function archiveSettledProformas(db: PrismaClient, taxInvoiceIds: string[], userId: string): Promise<number> {
  if (taxInvoiceIds.length === 0) return 0;
  const r = await db.invoice.updateMany({
    where: {
      docType: "proforma",
      archivedAt: null,
      convertedTo: { is: { id: { in: taxInvoiceIds }, docType: "tax_invoice", status: "paid" } },
    },
    data: { archivedAt: new Date(), archivedById: userId },
  });
  return r.count;
}

/**
 * Keep a tax invoice's archive flag in step with its payment status (Ferose, 13 Dec 2026: "I want
 * tax invoices also getting into archive if they are already paid"):
 * - a fully paid tax invoice among these ids is archived;
 * - an archived tax invoice among these ids that is no longer paid (a payment removed or edited, a
 *   credit note cancelled, line items changed) and is not cancelled comes back to the Invoices list,
 *   so money still owed is never hidden in the archive. A cancelled one stays where it is.
 * Returns how many were archived and restored.
 */
export async function syncTaxInvoiceArchive(
  db: PrismaClient,
  invoiceIds: string[],
  userId: string,
): Promise<{ archived: number; restored: number }> {
  if (invoiceIds.length === 0) return { archived: 0, restored: 0 };
  const archived = await db.invoice.updateMany({
    where: { id: { in: invoiceIds }, docType: "tax_invoice", status: "paid", archivedAt: null },
    data: { archivedAt: new Date(), archivedById: userId },
  });
  const restored = await db.invoice.updateMany({
    where: { id: { in: invoiceIds }, docType: "tax_invoice", status: { notIn: ["paid", "cancelled"] }, archivedAt: { not: null } },
    data: { archivedAt: null, archivedById: null },
  });
  return { archived: archived.count, restored: restored.count };
}

/** Same as syncTaxInvoiceArchive, for routes that change a payment status without closing sites. Never throws. */
export async function syncTaxInvoiceArchiveSafe(db: PrismaClient, invoiceIds: string[], userId: string): Promise<void> {
  try {
    await syncTaxInvoiceArchive(db, invoiceIds, userId);
  } catch (err) {
    console.error("[paidSiteClose] tax invoice archive sync failed", err);
  }
}

/** After payments change: archive settled PIs and paid tax invoices, then close the site of every
 *  order these invoices belong to. Never throws. */
export async function closeSitesForInvoices(db: PrismaClient, invoiceIds: string[], userId: string): Promise<void> {
  try {
    if (invoiceIds.length === 0) return;
    await archiveSettledProformas(db, invoiceIds, userId);
    await syncTaxInvoiceArchive(db, invoiceIds, userId);
    const sites = await db.site.findMany({
      where: { archivedAt: null, order: { invoices: { some: { id: { in: invoiceIds } } } } },
      select: { id: true },
    });
    for (const s of sites) await closeSiteIfPaid(db, s.id, userId);
  } catch (err) {
    console.error("[paidSiteClose] auto sign-off failed", err);
  }
}

/** After a stage update (e.g. Commissioned - Done): close the site if it is already fully paid. Never throws. */
export async function closeSiteIfPaidSafe(db: PrismaClient, siteId: string, userId: string): Promise<void> {
  try {
    await closeSiteIfPaid(db, siteId, userId);
  } catch (err) {
    console.error("[paidSiteClose] auto sign-off failed", err);
  }
}
