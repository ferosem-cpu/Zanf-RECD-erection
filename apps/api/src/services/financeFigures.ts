import { Prisma } from "@prisma/client";
import { INVOICE_STATUS, INVOICE_DOC_TYPE, CREDIT_NOTE_STATUS } from "@recd/shared";
import { prisma } from "../lib/prisma";
import { settledFromAllocations } from "./settlement";
import { splitPayment } from "./paymentSplit";
import { isPastDue } from "./ageing";
import { PAYABLE_BILL_STATUSES, billOutstanding } from "./payables";
import { SiteMatcher, type InferenceResult, type SiteSource } from "./siteFromDescription";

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

/** siteId / siteName kept (first site) for older callers; `sites` is the full list.
 *  siteSource says where `sites` came from; siteHint is the description snippet shown when there is none. */
export const siteFields = (sites: SiteRef[], siteSource: SiteSource = "linked", siteHint: string | null = null) => ({
  sites, siteId: sites[0]?.id ?? null, siteName: sites[0]?.name ?? null, siteSource, siteHint,
});

/** Linked sites are authoritative; only when there are none is the description consulted (display only, never saved). */
export function resolveSiteFields(linked: SiteRef[], infer: (() => InferenceResult) | null) {
  if (linked.length) return siteFields(linked, "linked", null);
  if (!infer) return siteFields([], "none", null);
  const r = infer();
  return siteFields(r.sites, r.siteSource, r.siteHint);
}

/** Every site with what the matcher needs. Archived sites included. Read-only; no contact fields. */
export async function loadSiteMatcher(): Promise<SiteMatcher> {
  const sites = await prisma.site.findMany({
    select: { id: true, companyName: true, address: true, customerLocation: { select: { name: true } }, order: { select: { customerId: true } } },
  });
  return new SiteMatcher((sites ?? []).map((s: any) => ({
    id: s.id, companyName: s.companyName ?? null, address: s.address ?? null,
    locationName: s.customerLocation?.name ?? null, customerId: s.order?.customerId ?? null,
  })));
}

export interface DescribedInvoice { notes?: string | null; lineItems?: { description: string; sortOrder?: number }[] | null }
/** Line descriptions in order, then notes. */
export const invoiceTextParts = (i: DescribedInvoice | null | undefined): string[] => [
  ...[...(i?.lineItems ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)).map((l) => l.description),
  i?.notes ?? "",
];
export const joinText = (parts: readonly (string | null | undefined)[]) => parts.filter(Boolean).join("\n");

export interface FinanceRowOptions { /** Look for a site in the description when none is linked (list endpoints only). */ inferSites?: boolean }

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
  /** "linked" (from the order/allocation), "description" (inferred at display time), "none". */
  siteSource: SiteSource;
  /** Short description snippet, only when siteSource is "none" and there is text. */
  siteHint: string | null;
  orderNumber: string | null;
  /** Invoices a receipt was allocated to. */
  invoices?: { id: string; invoiceNumber: string }[];
}

/** Open (issued / part-paid) tax invoices with their balance, net of issued credit notes.
 *  Balances of zero or below are kept: the card totals have always included them. */
export async function openInvoiceRows(now: Date, customerId?: string, opts: FinanceRowOptions = {}): Promise<FinanceRow[]> {
  const invoices = await prisma.invoice.findMany({
    where: {
      docType: INVOICE_DOC_TYPE.TAX_INVOICE,
      status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
      ...(customerId ? { customerId } : {}),
    },
    select: {
      id: true, invoiceNumber: true, status: true, total: true, issueDate: true, dueDate: true, customerId: true, notes: true,
      lineItems: { select: { description: true, sortOrder: true } },
      customer: { select: { name: true } },
      order: { select: { orderNumber: true, site: siteRef } },
      paymentAllocations: { select: { amount: true, payment: { select: { amount: true, tdsAmount: true } } } },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
    },
    orderBy: { issueDate: "asc" },
  });
  const matcher = opts.inferSites && invoices.some((i) => !i.order?.site) ? await loadSiteMatcher() : null;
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
      ...resolveSiteFields(collectSites([inv.order?.site]), matcher && (() => {
        const parts = invoiceTextParts(inv);
        return matcher.infer([joinText(parts)], { customerId: inv.customerId, customerName: inv.customer?.name }, parts);
      })),
      orderNumber: inv.order?.orderNumber ?? null,
    };
  });
}

/** Payable vendor invoices (services/payables.ts rule) with their outstanding amount. */
export async function openBillRows(now: Date, opts: FinanceRowOptions = {}): Promise<FinanceRow[]> {
  const bills = await prisma.bill.findMany({
    where: { status: { in: PAYABLE_BILL_STATUSES } },
    select: {
      id: true, billNumber: true, status: true, total: true, billDate: true, dueDate: true, notes: true,
      lineItems: { select: { description: true, sortOrder: true } },
      supplier: { select: { name: true } },
      payments: { select: { amount: true, tdsAmount: true } },
      allocations: { select: { site: siteRef, order: { select: { orderNumber: true, site: siteRef } } } },
    },
    orderBy: { billDate: "asc" },
  });
  const hasSite = (b: (typeof bills)[number]) => (b.allocations ?? []).some((a) => a.site ?? a.order?.site);
  const matcher = opts.inferSites && bills.some((b) => !hasSite(b)) ? await loadSiteMatcher() : null;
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
      // Bills have no customer scope: only a globally unique, long site name may be inferred.
      ...resolveSiteFields(sites, matcher && (() => {
        const parts = invoiceTextParts(b);
        return matcher.infer([joinText(parts)], null, parts);
      })),
      orderNumber: b.allocations?.find((a) => a.order)?.order?.orderNumber ?? null,
    };
  });
}

const range = (from: Date, before?: Date) => ({ gte: from, ...(before ? { lt: before } : {}) });

/** Customer receipts dated in [from, before). `amount` is cash only (TDS is not money received). */
export async function receiptRows(from: Date, before?: Date, opts: FinanceRowOptions = {}): Promise<FinanceRow[]> {
  const payments = await prisma.paymentReceived.findMany({
    where: { receivedDate: range(from, before) },
    select: {
      id: true, amount: true, tdsAmount: true, method: true, reference: true, receivedDate: true, customerId: true, notes: true,
      customer: { select: { name: true } },
      allocations: { select: { invoice: { select: { id: true, invoiceNumber: true, notes: true, lineItems: { select: { description: true, sortOrder: true } }, order: { select: { orderNumber: true, site: siteRef } } } } } },
      // Legacy single-invoice link, used when a receipt has no allocation rows.
      invoice: { select: { notes: true, lineItems: { select: { description: true, sortOrder: true } }, order: { select: { orderNumber: true, site: siteRef } } } },
    },
    orderBy: { receivedDate: "desc" },
  });
  const matcher = opts.inferSites ? await loadSiteMatcher() : null;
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
      // A receipt follows its invoices: each allocated invoice (and the legacy link) is read in the receipt's customer scope.
      ...resolveSiteFields(sites, matcher && (() => {
        const docs: DescribedInvoice[] = [...invoices, ...(p.invoice ? [p.invoice] : [])];
        const parts = [...docs.flatMap(invoiceTextParts), p.notes ?? ""];
        return matcher.infer([...docs.map((d) => joinText(invoiceTextParts(d))), p.notes ?? ""], { customerId: p.customerId, customerName: p.customer?.name }, parts);
      })),
      orderNumber: order?.orderNumber ?? null,
      invoices: invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoiceNumber })),
    };
  });
}

/** Expenses dated in [from, before). */
export async function expenseRows(from: Date, before?: Date, opts: FinanceRowOptions = {}): Promise<FinanceRow[]> {
  const expenses = await prisma.expense.findMany({
    where: { expenseDate: range(from, before) },
    select: {
      id: true, description: true, amount: true, expenseDate: true, method: true,
      category: { select: { label: true } },
      site: { select: { id: true, companyName: true, order: { select: { orderNumber: true } } } },
    },
    orderBy: { expenseDate: "desc" },
  });
  const matcher = opts.inferSites && expenses.some((e) => !e.site) ? await loadSiteMatcher() : null;
  return expenses.map((e) => ({
    id: e.id,
    kind: "expense",
    title: e.category?.label ?? "Expense",
    party: e.description,
    amount: D(e.amount),
    date: e.expenseDate,
    method: e.method,
    ...resolveSiteFields(collectSites([e.site]), matcher && (() => matcher.infer([e.description], null, [e.description]))),
    orderNumber: e.site?.order?.orderNumber ?? null,
  }));
}

/** Month boundaries and keys use server-local time, exactly as the dashboard figures always have. */
export const monthStart = (year: number, monthIndex: number) => new Date(year, monthIndex, 1);
export const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
