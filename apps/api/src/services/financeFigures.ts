import { Prisma } from "@prisma/client";
import { INVOICE_STATUS, INVOICE_DOC_TYPE, CREDIT_NOTE_STATUS } from "@recd/shared";
import { prisma } from "../lib/prisma";
import { settledFromAllocations } from "./settlement";
import { splitPayment } from "./paymentSplit";
import { isPastDue } from "./ageing";
import { PAYABLE_BILL_STATUSES, billOutstanding } from "./payables";

/**
 * The records behind each Finance dashboard figure. The card total (GET /finance/summary and the
 * monthly chart) and the click-through list (GET /finance/drilldown) both come from these
 * functions, so a list always adds up to the number that was clicked.
 * Queries use `select` with only what is shown: no contact or phone fields leave the API.
 */

const D = (n: number | string | Prisma.Decimal): Prisma.Decimal =>
  n instanceof Prisma.Decimal ? n : new Prisma.Decimal(String(n));
const ZERO = new Prisma.Decimal(0);

export const sumAmounts = (rows: { amount: Prisma.Decimal }[]): Prisma.Decimal => rows.reduce((s, r) => s.plus(r.amount), ZERO);

const siteRef = { select: { id: true, companyName: true } } as const;

export interface SiteRef { id: string; name: string | null }

/** Distinct sites (by id), sorted by name, from any mix of nullable site records. */
export function collectSites(list: Iterable<{ id: string; companyName: string | null } | null | undefined>): SiteRef[] {
  const byId = new Map<string, SiteRef>();
  for (const s of list) if (s && !byId.has(s.id)) byId.set(s.id, { id: s.id, name: s.companyName ?? null });
  return [...byId.values()].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id));
}

/** siteId / siteName kept (first site) for older callers; `sites` is the full list. */
const siteFields = (sites: SiteRef[]) => ({ sites, siteId: sites[0]?.id ?? null, siteName: sites[0]?.name ?? null });

export interface FinanceRow {
  id: string;
  kind: "invoice" | "bill" | "payment" | "expense";
  /** Document number, or category for an expense. */
  title: string;
  /** Customer or supplier name; the description for an expense. */
  party: string | null;
  amount: Prisma.Decimal;
  total?: Prisma.Decimal;
  date: Date;
  dueDate?: Date | null;
  status?: string | null;
  method?: string | null;
  reference?: string | null;
  overdue?: boolean;
  /** Every site this record maps to: none, one or several. */
  sites: SiteRef[];
  /** First of `sites` (kept for compatibility). */
  siteId: string | null;
  siteName: string | null;
  orderNumber: string | null;
  /** Invoices a receipt was allocated to. */
  invoices?: { id: string; invoiceNumber: string }[];
}

/** Open (issued / part-paid) tax invoices with their balance, net of issued credit notes.
 *  Balances of zero or below are kept: the card totals have always included them. */
export async function openInvoiceRows(now: Date, customerId?: string): Promise<FinanceRow[]> {
  const invoices = await prisma.invoice.findMany({
    where: {
      docType: INVOICE_DOC_TYPE.TAX_INVOICE,
      status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
      ...(customerId ? { customerId } : {}),
    },
    select: {
      id: true, invoiceNumber: true, status: true, total: true, issueDate: true, dueDate: true,
      customer: { select: { name: true } },
      order: { select: { orderNumber: true, site: siteRef } },
      paymentAllocations: { select: { amount: true, payment: { select: { amount: true, tdsAmount: true } } } },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
    },
    orderBy: { issueDate: "asc" },
  });
  return invoices.map((inv) => {
    const paid = settledFromAllocations(inv.paymentAllocations);
    const cnTotal = inv.creditNotes.reduce((s, cn) => s.plus(D(cn.total)), ZERO);
    const netTotal = D(inv.total).minus(cnTotal);
    return {
      id: inv.id,
      kind: "invoice",
      title: inv.invoiceNumber,
      party: inv.customer?.name ?? null,
      amount: (netTotal.isNegative() ? ZERO : netTotal).minus(paid),
      total: D(inv.total),
      date: inv.issueDate,
      dueDate: inv.dueDate,
      status: inv.status,
      overdue: isPastDue(inv.dueDate, now),
      ...siteFields(collectSites([inv.order?.site])),
      orderNumber: inv.order?.orderNumber ?? null,
    };
  });
}

/** Payable vendor invoices (services/payables.ts rule) with their outstanding amount. */
export async function openBillRows(now: Date): Promise<FinanceRow[]> {
  const bills = await prisma.bill.findMany({
    where: { status: { in: PAYABLE_BILL_STATUSES } },
    select: {
      id: true, billNumber: true, status: true, total: true, billDate: true, dueDate: true,
      supplier: { select: { name: true } },
      payments: { select: { amount: true, tdsAmount: true } },
      allocations: { select: { site: siteRef, order: { select: { orderNumber: true, site: siteRef } } } },
    },
    orderBy: { billDate: "asc" },
  });
  return bills.map((b) => {
    // An allocation names a site directly, or via its order's site.
    const sites = collectSites((b.allocations ?? []).map((a) => a.site ?? a.order?.site));
    return {
      id: b.id,
      kind: "bill",
      title: b.billNumber,
      party: b.supplier?.name ?? null,
      amount: D(billOutstanding(b.total, b.payments)),
      total: D(b.total),
      date: b.billDate,
      dueDate: b.dueDate,
      status: b.status,
      overdue: isPastDue(b.dueDate, now),
      ...siteFields(sites),
      orderNumber: b.allocations?.find((a) => a.order)?.order?.orderNumber ?? null,
    };
  });
}

const range = (from: Date, before?: Date) => ({ gte: from, ...(before ? { lt: before } : {}) });

/** Customer receipts dated in [from, before). `amount` is cash only (TDS is not money received). */
export async function receiptRows(from: Date, before?: Date): Promise<FinanceRow[]> {
  const payments = await prisma.paymentReceived.findMany({
    where: { receivedDate: range(from, before) },
    select: {
      id: true, amount: true, tdsAmount: true, method: true, reference: true, receivedDate: true,
      customer: { select: { name: true } },
      allocations: { select: { invoice: { select: { id: true, invoiceNumber: true, order: { select: { orderNumber: true, site: siteRef } } } } } },
      // Legacy single-invoice link, used when a receipt has no allocation rows.
      invoice: { select: { order: { select: { orderNumber: true, site: siteRef } } } },
    },
    orderBy: { receivedDate: "desc" },
  });
  return payments.map((p) => {
    const invoices = (p.allocations ?? []).map((a) => a.invoice).filter(Boolean);
    const order = invoices.find((i) => i.order)?.order ?? p.invoice?.order ?? null;
    const sites = collectSites([...invoices.map((i) => i.order?.site), p.invoice?.order?.site]);
    return {
      id: p.id,
      kind: "payment",
      title: p.reference || "Receipt",
      party: p.customer?.name ?? null,
      amount: splitPayment(p).cash,
      date: p.receivedDate,
      method: p.method,
      reference: p.reference,
      ...siteFields(sites),
      orderNumber: order?.orderNumber ?? null,
      invoices: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber })),
    };
  });
}

/** Expenses dated in [from, before). */
export async function expenseRows(from: Date, before?: Date): Promise<FinanceRow[]> {
  const expenses = await prisma.expense.findMany({
    where: { expenseDate: range(from, before) },
    select: {
      id: true, description: true, amount: true, expenseDate: true, method: true,
      category: { select: { label: true } },
      site: { select: { id: true, companyName: true, order: { select: { orderNumber: true } } } },
    },
    orderBy: { expenseDate: "desc" },
  });
  return expenses.map((e) => ({
    id: e.id,
    kind: "expense",
    title: e.category?.label ?? "Expense",
    party: e.description,
    amount: D(e.amount),
    date: e.expenseDate,
    method: e.method,
    ...siteFields(collectSites([e.site])),
    orderNumber: e.site?.order?.orderNumber ?? null,
  }));
}

/** Month boundaries and keys use server-local time, exactly as the dashboard figures always have. */
export const monthStart = (year: number, monthIndex: number) => new Date(year, monthIndex, 1);
export const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
