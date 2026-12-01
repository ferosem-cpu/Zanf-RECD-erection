/**
 * How a converted proforma is shown (Dec 2026).
 *
 * Payments are always recorded against the tax invoice a proforma was converted to, so the PI
 * itself kept showing "Issued / Overdue, Paid 0, Balance = full amount" for ever (e.g. Kaynes Hotel:
 * PI/2026-27/0006 looked unpaid while INV/2026-27/0007 was Paid). Display only - the PI's stored
 * status is not changed, and PIs stay out of ledgers/receivables (2 Nov rule).
 * A PI whose tax invoice was cancelled is shown as a normal open PI again.
 */
import { Prisma } from "@prisma/client";
import { settledFromAllocations, netInvoiceTotal, type AllocationForSettlement } from "./settlement";

export interface ConvertedTarget {
  id: string;
  invoiceNumber: string;
  status: string;
  total: Prisma.Decimal | string;
  paymentAllocations: AllocationForSettlement[];
  creditNotes: { total: Prisma.Decimal | string }[];
}

export interface SettledVia {
  id: string;
  invoiceNumber: string;
  status: string;
  amountPaid: Prisma.Decimal;
  balance: Prisma.Decimal;
}

/** null when the PI should be shown as itself (not converted, or its tax invoice is cancelled/draft). */
export function settledViaTaxInvoice(target: ConvertedTarget | null | undefined): SettledVia | null {
  if (!target) return null;
  if (target.status === "cancelled" || target.status === "draft") return null;
  const paid = settledFromAllocations(target.paymentAllocations);
  const cn = target.creditNotes.reduce((s, c) => s.plus(new Prisma.Decimal(c.total)), new Prisma.Decimal(0));
  const net = netInvoiceTotal(new Prisma.Decimal(target.total), cn);
  return { id: target.id, invoiceNumber: target.invoiceNumber, status: target.status, amountPaid: paid, balance: net.minus(paid) };
}

export const convertedTargetSelect = {
  id: true,
  invoiceNumber: true,
  status: true,
  total: true,
  paymentAllocations: { select: { amount: true, payment: { select: { amount: true, tdsAmount: true } } } },
  creditNotes: { where: { status: "issued" }, select: { total: true } },
} as const;
