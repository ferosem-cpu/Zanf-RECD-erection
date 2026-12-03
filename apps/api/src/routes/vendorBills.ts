/**
 * /vendor bills and payments (plan section 5), read-only. Money comes from services/payables.ts: an amount is due
 * only on payable bills (verified, approved, partially paid); settled = cash + TDS, counted once. Never the
 * attachment, extraction data, notes or rejection reason (Q10: status only).
 */
import type { Router, Response } from "express";
import { BILL_STATUS } from "@recd/shared";
import { billOutstanding, billSettled, isPayableStatus } from "../services/payables";
import { billWhere, paymentWhere, type VendorScope } from "../services/vendorScope";
import type { VendorPortalDeps, VendorRequest } from "./vendorPortal";

const LABELS: Record<string, string> = {
  [BILL_STATUS.UPLOADED]: "Under review",
  [BILL_STATUS.VERIFIED]: "Payable",
  [BILL_STATUS.APPROVED]: "Payable",
  [BILL_STATUS.PARTIALLY_PAID]: "Partly paid",
  [BILL_STATUS.PAID]: "Paid",
  [BILL_STATUS.REJECTED]: "Rejected",
  [BILL_STATUS.CANCELLED]: "Cancelled",
};

const money = (v: unknown) => Number(v ?? 0).toFixed(2);

export function billView(bill: any) {
  const payable = isPayableStatus(bill.status);
  const showSettled = payable || bill.status === BILL_STATUS.PAID;
  return {
    id: bill.id,
    billNumber: bill.billNumber,
    billDate: bill.billDate,
    dueDate: bill.dueDate,
    total: money(bill.total),
    status: bill.status,
    statusLabel: LABELS[bill.status] ?? "In progress",
    settled: showSettled ? money(billSettled(bill.payments)) : null,
    outstanding: payable ? money(billOutstanding(bill.total, bill.payments)) : null,
  };
}

const billSelect = {
  id: true, billNumber: true, billDate: true, dueDate: true, total: true, status: true,
  payments: { select: { amount: true, tdsAmount: true } },
} as const;

/** What Zan-F still owes this vendor: payable bills with a balance. */
export async function outstandingSummary(db: any, scope: VendorScope): Promise<{ count: number; amount: string }> {
  const bills = await db.bill.findMany({ where: billWhere(scope), select: billSelect });
  const due = bills.map(billView).map((b: ReturnType<typeof billView>) => Number(b.outstanding ?? 0)).filter((v: number) => v > 0);
  return { count: due.length, amount: money(due.reduce((sum: number, v: number) => sum + Math.round(v * 100), 0) / 100) };
}

export function addVendorBillRoutes(router: Router, deps: VendorPortalDeps, send: (res: Response, body: unknown) => void): void {
  router.get("/bills", async (req: VendorRequest, res) => {
    const bills = await deps.db.bill.findMany({ where: billWhere(req.scope!), select: billSelect, orderBy: { billDate: "desc" }, take: 300 });
    send(res, { bills: bills.map(billView), outstanding: await outstandingSummary(deps.db, req.scope!) });
  });

  router.get("/payments", async (req: VendorRequest, res) => {
    const payments = await deps.db.paymentMade.findMany({
      where: paymentWhere(req.scope!),
      select: { id: true, paidDate: true, amount: true, tdsAmount: true, method: true, reference: true, bill: { select: { billNumber: true } } },
      orderBy: { paidDate: "desc" },
      take: 300,
    });
    send(res, {
      payments: payments.map((p: any) => ({
        id: p.id,
        paidDate: p.paidDate,
        amount: money(p.amount),
        tdsAmount: money(p.tdsAmount),
        method: p.method,
        reference: p.reference,
        billNumber: p.bill?.billNumber ?? null,
      })),
    });
  });
}
