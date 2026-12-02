import { Router } from "express";
import { Prisma } from "@prisma/client";
import { PERMISSION_KEY, INVOICE_STATUS, INVOICE_DOC_TYPE, BILL_STATUS, CREDIT_NOTE_STATUS } from "@recd/shared";
import { prisma } from "../lib/prisma";
import { authenticate, requirePermission } from "../middleware/auth";
import { asString, asOptionalString } from "../lib/params";
import { settledFromAllocations } from "../services/settlement";
import { ageingBucket } from "../services/ageing";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";
import { collectSites, loadSiteMatcher, resolveSiteFields, invoiceTextParts, joinText, type SiteRef, openInvoiceRows, openBillRows, receiptRows, expenseRows, sumAmounts, monthStart, monthKey, type FinanceRow } from "../services/financeFigures";
import { PAYABLE_BILL_STATUSES, billOutstanding } from "../services/payables";

export const financeDashboardRouter = Router();
financeDashboardRouter.use(authenticate);

const D = (n: number | string | Prisma.Decimal): Prisma.Decimal =>
  n instanceof Prisma.Decimal ? n : new Prisma.Decimal(String(n));

// Settled = cash allocated to this invoice + that cash's pro-rata share of each allocating
// payment's TDS (see services/settlement.ts). Raw PaymentReceived.amount summed via the
// legacy invoiceId relation under-counts once a payment can be split across invoices or
// carry TDS (Phase C) - this must stay the ONE definition of "paid" the dashboard uses,
// same one recomputeInvoiceSettlement persists onto Invoice.status.

financeDashboardRouter.get("/summary", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), async (_req, res) => {
  const now = new Date();
  const thisMonth = monthStart(now.getFullYear(), now.getMonth());

  // Each figure is the sum of exactly the rows GET /finance/drilldown lists (services/financeFigures.ts).
  const invoices = await openInvoiceRows(now);
  const overdue = invoices.filter((i) => i.overdue);

  res.json({
    outstandingReceivables: sumAmounts(invoices),
    outstandingPayables: sumAmounts(await openBillRows(now)),
    receivedThisMonth: sumAmounts(await receiptRows(thisMonth)),
    overdueInvoiceCount: overdue.length,
    overdueInvoiceValue: sumAmounts(overdue),
    expensesThisMonth: sumAmounts(await expenseRows(thisMonth)),
  });
});

const DRILLDOWN_VIEWS = ["receivables", "payables", "overdue", "received", "expenses"] as const;

/** The records behind one dashboard figure. Read-only; same permission as the dashboard. */
financeDashboardRouter.get("/drilldown", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), denyExternalAccounts, async (req, res) => {
  const view = DRILLDOWN_VIEWS.find((v) => v === asOptionalString(req.query.view));
  if (!view) return res.status(400).json({ error: "Unknown view" });
  const month = asOptionalString(req.query.month);
  if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: "month must be YYYY-MM" });
  const customerId = asOptionalString(req.query.customerId);

  const now = new Date();
  let rows: FinanceRow[];
  let period: string | null = null;
  if (view === "received" || view === "expenses") {
    // Without ?month this is the "this month" card (no upper bound, like the card);
    // with it, one bar of the 12-month chart.
    const from = month ? monthStart(Number(month.slice(0, 4)), Number(month.slice(5)) - 1) : monthStart(now.getFullYear(), now.getMonth());
    const before = month ? monthStart(from.getFullYear(), from.getMonth() + 1) : undefined;
    period = monthKey(from);
    rows = view === "received" ? await receiptRows(from, before, { inferSites: true }) : await expenseRows(from, before, { inferSites: true });
    rows = rows.filter((r) => !r.amount.isZero()); // TDS-only receipts carry no cash
  } else if (view === "payables") {
    rows = (await openBillRows(now, { inferSites: true })).filter((r) => !r.amount.isZero());
  } else {
    const invoices = await openInvoiceRows(now, view === "receivables" ? customerId : undefined, { inferSites: true });
    if (view === "overdue") rows = invoices.filter((r) => r.overdue);
    // One customer's list is opened from an ageing-report row, which skips balances of zero or below.
    else rows = invoices.filter((r) => (customerId ? r.amount.gt(0) : !r.amount.isZero()));
  }

  res.json({ view, month: period, count: rows.length, total: sumAmounts(rows), rows });
});

financeDashboardRouter.get("/reports/receivables", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), denyExternalAccounts, async (_req, res) => {
  const now = new Date();
  const invoices = await prisma.invoice.findMany({
    where: { docType: INVOICE_DOC_TYPE.TAX_INVOICE, status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] } },
    include: {
      paymentAllocations: { select: { amount: true, payment: { select: { amount: true, tdsAmount: true } } } },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
      customer: { select: { id: true, name: true } },
      order: { select: { site: { select: { id: true, companyName: true } } } },
      lineItems: { select: { description: true, sortOrder: true } },
    },
  });
  // Open invoices behind each customer's balance that have no linked site: read in the customer's scope at the end.
  const unlinked = new Map<string, typeof invoices>();
  const matcher = invoices.some((i) => !i.order?.site) ? await loadSiteMatcher() : null;

  const byCustomer = new Map<string, any>();
  for (const inv of invoices) {
    const paid = settledFromAllocations(inv.paymentAllocations);
    const cnTotal = inv.creditNotes.reduce((s, cn) => s.plus(D(cn.total)), new Prisma.Decimal(0));
    const netTotal = D(inv.total).minus(cnTotal);
    const balance = (netTotal.isNegative() ? new Prisma.Decimal(0) : netTotal).minus(paid);
    if (balance.lte(0)) continue;
    const { bucket } = ageingBucket(inv.dueDate ?? inv.issueDate, now);

    let row = byCustomer.get(inv.customerId);
    if (!row) {
      row = { customerId: inv.customerId, customerName: inv.customer.name, outstanding: new Prisma.Decimal(0), current: new Prisma.Decimal(0), days0_30: new Prisma.Decimal(0), days31_60: new Prisma.Decimal(0), days61_90: new Prisma.Decimal(0), days90Plus: new Prisma.Decimal(0), sites: [] as SiteRef[] };
      byCustomer.set(inv.customerId, row);
    }
    row.outstanding = row.outstanding.plus(balance);
    row[bucket] = row[bucket].plus(balance);
    // Sites of the invoices that make up this balance (the same ones the customer's drill-down lists).
    row.sites = collectSites([...row.sites.map((s: SiteRef) => ({ id: s.id, companyName: s.name })), inv.order?.site]);
    if (!inv.order?.site) unlinked.set(inv.customerId, [...(unlinked.get(inv.customerId) ?? []), inv]);
  }

  // Linked sites stay authoritative. A customer row with none falls back to the description of its open
  // invoices (display only): the matched sites, else the first invoice's snippet.
  for (const row of byCustomer.values()) {
    const list = unlinked.get(row.customerId) ?? [];
    Object.assign(row, resolveSiteFields(row.sites, matcher && (() => {
      const hits = list.map((inv) => matcher.infer([joinText(invoiceTextParts(inv))], { customerId: inv.customerId, customerName: inv.customer?.name }, invoiceTextParts(inv)));
      const sites = collectSites(hits.flatMap((h) => h.sites).map((s) => ({ id: s.id, companyName: s.name })));
      return { sites, siteSource: sites.length ? "description" : "none", siteHint: sites.length ? null : hits.find((h) => h.siteHint)?.siteHint ?? null };
    })));
    delete row.siteId; delete row.siteName; // aging rows only ever had `sites`; keep that shape plus the new fields
  }

  res.json(Array.from(byCustomer.values()));
});

financeDashboardRouter.get("/reports/payables", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), async (_req, res) => {
  const now = new Date();
  const bills = await prisma.bill.findMany({
    where: { status: { in: PAYABLE_BILL_STATUSES } },
    include: { payments: { select: { amount: true, tdsAmount: true } }, supplier: { select: { id: true, name: true } } },
  });

  const bySupplier = new Map<string, any>();
  for (const b of bills) {
    const balance = D(billOutstanding(b.total, b.payments));
    if (balance.lte(0)) continue;
    const { bucket } = ageingBucket(b.dueDate ?? b.billDate, now);

    let row = bySupplier.get(b.supplierId);
    if (!row) {
      row = { supplierId: b.supplierId, supplierName: b.supplier.name, outstanding: new Prisma.Decimal(0), current: new Prisma.Decimal(0), days0_30: new Prisma.Decimal(0), days31_60: new Prisma.Decimal(0), days61_90: new Prisma.Decimal(0), days90Plus: new Prisma.Decimal(0) };
      bySupplier.set(b.supplierId, row);
    }
    row.outstanding = row.outstanding.plus(balance);
    row[bucket] = row[bucket].plus(balance);
  }

  res.json(Array.from(bySupplier.values()));
});

financeDashboardRouter.get("/reports/gst-summary", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), async (req, res) => {
  const from = asOptionalString(req.query.from);
  const to = asOptionalString(req.query.to);

  const taxInvoices = await prisma.invoice.findMany({
    where: { docType: "tax_invoice", status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID, INVOICE_STATUS.PAID] }, issueDate: from || to ? { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined } : undefined },
  });
  const bills = await prisma.bill.findMany({
    where: {
      // Rejected/cancelled/deleted bills were never a purchase - no input tax on them.
      status: { notIn: [BILL_STATUS.REJECTED, BILL_STATUS.CANCELLED, BILL_STATUS.DELETED] },
      billDate: from || to ? { gte: from ? new Date(from) : undefined, lte: to ? new Date(to) : undefined } : undefined,
    },
  });

  const rows = new Map<string, any>();

  for (const inv of taxInvoices) {
    const m = monthKey(inv.issueDate);
    if (!rows.has(m)) rows.set(m, { month: m, taxableValue: new Prisma.Decimal(0), cgst: new Prisma.Decimal(0), sgst: new Prisma.Decimal(0), igst: new Prisma.Decimal(0) });
    const r = rows.get(m);
    r.taxableValue = r.taxableValue.plus(D(inv.subtotal));
    r.cgst = r.cgst.plus(D(inv.cgstAmount));
    r.sgst = r.sgst.plus(D(inv.sgstAmount));
    r.igst = r.igst.plus(D(inv.igstAmount));
  }
  for (const b of bills) {
    const m = monthKey(b.billDate);
    if (!rows.has(m)) rows.set(m, { month: m, taxableValue: new Prisma.Decimal(0), cgst: new Prisma.Decimal(0), sgst: new Prisma.Decimal(0), igst: new Prisma.Decimal(0) });
    const r = rows.get(m);
    r.taxableValue = r.taxableValue.plus(D(b.subtotal));
    r.cgst = r.cgst.plus(D(b.taxAmount).div(2));
    r.sgst = r.sgst.plus(D(b.taxAmount).div(2));
    r.igst = r.igst.plus(0);
  }

  res.json(Array.from(rows.values()).sort((a, b) => a.month.localeCompare(b.month)));
});

financeDashboardRouter.get("/reports/monthly-revenue", requirePermission(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD), async (req, res) => {
  const months = parseInt(asString(req.query.months ?? "12"), 10) || 12;
  const now = new Date();
  const rows: any[] = [];
  const paymentsByMonth = new Map<string, Prisma.Decimal>();
  const expensesByMonth = new Map<string, Prisma.Decimal>();

  const startMonth = monthStart(now.getFullYear(), now.getMonth() - (months - 1));
  for (const p of await receiptRows(startMonth)) {
    const m = monthKey(p.date);
    paymentsByMonth.set(m, (paymentsByMonth.get(m) ?? new Prisma.Decimal(0)).plus(p.amount));
  }
  for (const e of await expenseRows(startMonth)) {
    const m = monthKey(e.date);
    expensesByMonth.set(m, (expensesByMonth.get(m) ?? new Prisma.Decimal(0)).plus(e.amount));
  }

  for (let i = 0; i < months; i++) {
    const d = new Date(startMonth.getFullYear(), startMonth.getMonth() + i, 1);
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    rows.push({ month: m, revenue: paymentsByMonth.get(m) ?? new Prisma.Decimal(0), expenses: expensesByMonth.get(m) ?? new Prisma.Decimal(0) });
  }
  res.json(rows);
});
