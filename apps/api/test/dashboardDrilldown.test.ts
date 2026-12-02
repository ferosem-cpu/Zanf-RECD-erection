import "./_testEnv";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import { Prisma } from "@prisma/client";
import { PERMISSION_KEY as P } from "@recd/shared";
import { prisma } from "../src/lib/prisma";
import { dashboardRouter } from "../src/routes/dashboard";
import { financeDashboardRouter } from "../src/routes/financeDashboard";

// Card -> record list endpoints against a fake Prisma (no DB). The fake honours the date range,
// status, phase and assignee filters the routes send, so "list adds up to the card" is a real check.

const D = (n: number | string) => new Prisma.Decimal(String(n));
const now = new Date();
const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 12);
const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 10, 12);
const lastMonthKey = `${lastMonth.getFullYear()}-${String(lastMonth.getMonth() + 1).padStart(2, "0")}`;
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

const order = { orderNumber: "ORD-1", customer: { name: "Acme" }, site: { id: "site1", companyName: "Acme Plant" } };
const order2 = { orderNumber: "ORD-2", customer: { name: "Acme" }, site: { id: "site2", companyName: "Beta Works" } };
const order3 = { orderNumber: "ORD-3", customer: { name: "Acme" }, site: { id: "site3", companyName: "Gamma Yard" } };
const inv = (id: string, total: number, paid: number, creditNote: number, dueDate: Date | null) => ({
  id, invoiceNumber: id.toUpperCase(), docType: "tax_invoice", status: paid ? "partially_paid" : "issued", total: D(total), issueDate: daysAgo(60), dueDate,
  customerId: "c1", customer: { name: "Acme" }, order,
  paymentAllocations: paid ? [{ amount: D(paid), payment: { amount: D(paid), tdsAmount: D(0) } }] : [],
  creditNotes: creditNote ? [{ total: D(creditNote) }] : [],
});

const FIXTURE = {
  invoice: [inv("inv1", 1000, 200, 100, daysAgo(20)), inv("inv2", 500, 0, 0, daysAgo(-20)), { ...inv("inv3", 300, 0, 0, null), order: null }, { ...inv("inv4", 100, 150, 0, null), customerId: "c2" }],
  bill: [
    { id: "b1", billNumber: "B-1", status: "approved", total: D(800), billDate: daysAgo(40), dueDate: daysAgo(10), supplier: { name: "Steel Co" }, payments: [{ amount: D(250), tdsAmount: D(50) }], allocations: [{ site: { id: "site1", companyName: "Acme Plant" }, order: null }, { site: null, order: { orderNumber: "ORD-2", site: { id: "site2", companyName: "Beta Works" } } }, { site: { id: "site1", companyName: "Acme Plant" }, order: null }] },
    { id: "b2", billNumber: "B-2", status: "approved", total: D(100), billDate: daysAgo(40), dueDate: null, supplier: { name: "Paid Co" }, payments: [{ amount: D(100), tdsAmount: D(0) }], allocations: [] },
  ],
  paymentReceived: [
    { id: "p1", amount: D(400), tdsAmount: D(10), method: "upi", reference: "UTR1", receivedDate: thisMonth, customer: { name: "Acme" }, allocations: [{ invoice: { id: "inv1", invoiceNumber: "INV1", order } }, { invoice: { id: "inv2", invoiceNumber: "INV2", order: order2 } }] },
    { id: "p2", amount: D(50), tdsAmount: D(0), method: "tds", reference: null, receivedDate: thisMonth, customer: { name: "Acme" }, allocations: [] },
    { id: "p3", amount: D(900), tdsAmount: D(0), method: "cash", reference: null, receivedDate: lastMonth, customer: { name: "Acme" }, allocations: [] },
  ],
  expense: [
    { id: "e1", description: "Diesel", amount: D(70), expenseDate: thisMonth, method: "cash", category: { label: "Fuel" }, site: null },
    { id: "e2", description: "Crane", amount: D(30), expenseDate: lastMonth, method: "cash", category: { label: "Hire" }, site: { id: "site1", companyName: "Acme Plant", order: { orderNumber: "ORD-1" } } },
  ],
  site: [
    { id: "site1", companyName: "Acme Plant", updatedAt: now, archivedAt: null, currentStage: { label: "Delivered", phase: "SUPPLY" }, assignedEngineer: null, vendor: null, order },
    { id: "site2", companyName: "Old Plant", updatedAt: now, archivedAt: now, currentStage: { label: "Signed off", phase: "COMMISSIONING" }, assignedEngineer: { name: "Ravi" }, vendor: { name: "V1" }, order },
  ],
  complaint: [
    { id: "t1", ticketNumber: "CMP-1", category: "noise", severity: "low", status: "open", createdAt: now, assignedToId: "someone", assignedTo: { name: "Ravi" }, site: { id: "site1", companyName: "Acme Plant", order } },
  ],
};

function matches(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
    if (v === undefined) return true;
    const val = row[k];
    if (v instanceof Date || typeof v !== "object") return val === v;
    if (v.in) return v.in.includes(val);
    if (v.gte || v.lt) return (!v.gte || val >= v.gte) && (!v.lt || val < v.lt);
    return matches(val, v);
  });
}

interface Who { perms: string[]; vendorId?: string; customerId?: string }

async function call(t: TestContext, who: Who, path: string) {
  const replace = (key: string, value: unknown) => {
    const original = Object.getOwnPropertyDescriptor(prisma, key);
    Object.defineProperty(prisma, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(prisma, key, original); else Reflect.deleteProperty(prisma, key); });
  };
  replace("user", { findUnique: async () => ({ id: "u1", isActive: true, customerId: who.customerId ?? null, vendorId: who.vendorId ?? null, vendor: who.vendorId ? { status: "approved" } : null, role: { key: "owner_admin", permissions: who.perms.map((key) => ({ permission: { key } })) } }) });
  for (const [model, rows] of Object.entries(FIXTURE)) {
    replace(model, {
      findMany: async (a: any = {}) => (rows as any[]).filter((r) => matches(r, a.where)),
      groupBy: async (a: any = {}) => {
        const counts = new Map<string, number>();
        for (const r of (rows as any[]).filter((x) => matches(x, a.where))) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
        return [...counts].map(([status, n]) => ({ status, _count: { _all: n } }));
      },
    });
  }
  const app = express();
  app.use("/dashboard", dashboardRouter);
  app.use("/finance", financeDashboardRouter);
  const server = app.listen(0);
  t.after(() => server.close());
  const token = jwt.sign({ userId: "u1", roleKey: "owner_admin" }, process.env.JWT_SECRET!);
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json()) as any };
}

const FIN: Who = { perms: [P.VIEW_FINANCE_DASHBOARD] };
const OWNER: Who = { perms: [P.VIEW_DASHBOARD, P.VIEW_SITE_STATUS, P.VIEW_COMPLAINTS_OVERVIEW] };
const num = (v: unknown) => Number(v);

test("each finance card's list adds up to the card", async (t) => {
  const summary = (await call(t, FIN, "/finance/summary")).body;
  const view = async (v: string) => (await call(t, FIN, `/finance/drilldown?view=${v}`)).body;
  const pairs: [string, unknown][] = [
    ["receivables", summary.outstandingReceivables], ["payables", summary.outstandingPayables], ["overdue", summary.overdueInvoiceValue],
    ["received", summary.receivedThisMonth], ["expenses", summary.expensesThisMonth],
  ];
  for (const [v, card] of pairs) {
    const body = await view(v);
    assert.equal(num(body.total), num(card), v);
    assert.equal(body.rows.reduce((s: number, r: any) => s + num(r.amount), 0), num(card), v);
  }
  assert.equal((await view("overdue")).count, summary.overdueInvoiceCount);
  // The figures themselves: 1000-100-200 + 500 + 300 - 50 (overpaid); 800-300; cash only this month.
  assert.deepEqual(
    [summary.outstandingReceivables, summary.outstandingPayables, summary.receivedThisMonth, summary.expensesThisMonth].map(num),
    [1450, 500, 400, 70],
  );
});

test("one customer's receivables add up to their ageing-report row", async (t) => {
  const ageing = (await call(t, FIN, "/finance/reports/receivables")).body;
  for (const customerId of ["c1", "c2"]) {
    const list = (await call(t, FIN, `/finance/drilldown?view=receivables&customerId=${customerId}`)).body;
    assert.equal(num(list.total), num(ageing.find((r: any) => r.customerId === customerId)?.outstanding ?? 0), customerId);
  }
});

test("rows carry the identifiers needed to link to records", async (t) => {
  const [r] = (await call(t, FIN, "/finance/drilldown?view=overdue")).body.rows;
  assert.deepEqual([r.id, r.kind, r.title, r.party, r.siteId, r.orderNumber], ["inv1", "invoice", "INV1", "Acme", "site1", "ORD-1"]);
  const received = (await call(t, FIN, "/finance/drilldown?view=received")).body.rows;
  assert.deepEqual(received.map((x: any) => x.id), ["p1"], "TDS-only receipt carries no cash");
  assert.deepEqual(received[0].invoices, [{ id: "inv1", invoiceNumber: "INV1" }, { id: "inv2", invoiceNumber: "INV2" }]);
  assert.equal((await call(t, FIN, "/finance/drilldown?view=payables")).body.rows.length, 1, "settled bill not listed");
});

test("a month on the cash chart lists that month's receipts and expenses, matching the bar", async (t) => {
  const chart = (await call(t, FIN, "/finance/reports/monthly-revenue?months=12")).body;
  const bar = chart.find((m: any) => m.month === lastMonthKey);
  const received = (await call(t, FIN, `/finance/drilldown?view=received&month=${lastMonthKey}`)).body;
  const expenses = (await call(t, FIN, `/finance/drilldown?view=expenses&month=${lastMonthKey}`)).body;
  assert.equal(received.month, lastMonthKey);
  assert.deepEqual(received.rows.map((x: any) => x.id), ["p3"]);
  assert.deepEqual(expenses.rows.map((x: any) => x.id), ["e2"]);
  assert.equal(num(received.total), num(bar.revenue));
  assert.equal(num(expenses.total), num(bar.expenses));
});

test("empty month gives an empty list; bad parameters are rejected", async (t) => {
  const empty = (await call(t, FIN, "/finance/drilldown?view=received&month=2001-01")).body;
  assert.deepEqual([empty.count, num(empty.total), empty.rows], [0, 0, []]);
  for (const q of ["view=everything", "", "view=received&month=2026-13", "view=received&month=last"]) {
    assert.equal((await call(t, FIN, `/finance/drilldown?${q}`)).status, 400, q);
  }
  assert.equal((await call(t, OWNER, "/dashboard/sites?phase=NOPE")).status, 400);
  assert.equal((await call(t, OWNER, "/dashboard/complaints?status=nope")).status, 400);
  assert.deepEqual((await call(t, OWNER, "/dashboard/complaints?status=closed")).body, []);
  assert.deepEqual((await call(t, OWNER, "/dashboard/sites?phase=TESTING")).body, []);
});

test("finance drill-down is refused without finance access, and to vendor or customer accounts", async (t) => {
  for (const who of [OWNER, { perms: [P.MANAGE_INVOICES, P.RECORD_PAYMENTS] }, { ...FIN, vendorId: "v1" }, { ...FIN, customerId: "c1" }]) {
    const res = await call(t, who, "/finance/drilldown?view=receivables");
    assert.equal(res.status, 403, JSON.stringify(who));
    assert.equal(res.body.rows, undefined);
  }
});

test("dashboard drill-downs need dashboard access (sites also site access) and refuse external accounts", async (t) => {
  const denied: Who[] = [FIN, { perms: [P.VIEW_SITE_STATUS, P.MANAGE_COMPLAINTS] }, { ...OWNER, vendorId: "v1" }, { ...OWNER, customerId: "c1" }];
  for (const who of denied) {
    for (const path of ["/dashboard/sites?phase=SUPPLY", "/dashboard/complaints?status=open"]) {
      assert.equal((await call(t, who, path)).status, 403, `${path} ${JSON.stringify(who)}`);
    }
  }
  assert.equal((await call(t, { perms: [P.VIEW_DASHBOARD] }, "/dashboard/sites?phase=SUPPLY")).status, 403);
});

test("phase lists match the phase counts, archived sites included and flagged", async (t) => {
  const counts = (await call(t, OWNER, "/dashboard")).body;
  for (const phase of Object.keys(counts.sitesByPhase)) {
    assert.equal((await call(t, OWNER, `/dashboard/sites?phase=${phase}`)).body.length, counts.sitesByPhase[phase], phase);
  }
  const [site] = (await call(t, OWNER, "/dashboard/sites?phase=COMMISSIONING")).body;
  assert.deepEqual([site.id, site.siteName, site.orderNumber, site.customerName, site.archived], ["site2", "Old Plant", "ORD-1", "Acme", true]);
});

test("complaint counts and lists share the complaint-list scope", async (t) => {
  const all = await call(t, OWNER, "/dashboard/complaints?status=open");
  assert.deepEqual([all.body.length, all.body[0].id, all.body[0].siteId], [1, "t1", "site1"]);
  // Dashboard access without complaint oversight: only complaints assigned to the caller.
  const narrow: Who = { perms: [P.VIEW_DASHBOARD] };
  assert.deepEqual((await call(t, narrow, "/dashboard/complaints?status=open")).body, []);
  assert.equal((await call(t, narrow, "/dashboard")).body.complaintsByStatus.open, 0);
});

const names = (r: any) => r.sites.map((s: any) => s.name);

test("every finance view lists the sites each row maps to: none, one or several", async (t) => {
  const rows = async (q: string) => (await call(t, FIN, `/finance/drilldown?${q}`)).body.rows as any[];
  const byId = (list: any[], id: string) => list.find((r) => r.id === id);
  const receivables = await rows("view=receivables");
  assert.deepEqual(byId(receivables, "inv1").sites, [{ id: "site1", name: "Acme Plant" }]);
  assert.deepEqual(byId(receivables, "inv3").sites, [], "invoice with no order has no site");
  assert.equal(byId(receivables, "inv3").siteId, null);
  assert.deepEqual(names(byId(await rows("view=overdue"), "inv1")), ["Acme Plant"]);
  const [bill] = await rows("view=payables");
  assert.deepEqual(bill.sites, [{ id: "site1", name: "Acme Plant" }, { id: "site2", name: "Beta Works" }], "several sites, deduplicated, via allocation site or order");
  assert.equal(bill.siteId, "site1");
  const [receipt] = await rows("view=received");
  assert.deepEqual(names(receipt), ["Acme Plant", "Beta Works"], "receipt allocated to invoices on two sites");
  assert.deepEqual(await rows("view=expenses").then((l) => l.map((r) => [r.id, names(r)])), [["e1", []]], "expense with no site");
  const month = `month=${lastMonthKey}`;
  assert.deepEqual((await rows(`view=received&${month}`)).map((r) => [r.id, names(r)]), [["p3", []]]);
  assert.deepEqual((await rows(`view=expenses&${month}`)).map((r) => [r.id, names(r)]), [["e2", ["Acme Plant"]]]);
  assert.deepEqual((await rows("view=receivables&customerId=c1")).map((r) => [r.id, names(r)]).sort(), [["inv1", ["Acme Plant"]], ["inv2", ["Acme Plant"]], ["inv3", []]]);
});

test("the ageing report lists each customer's sites, and carries no contact fields", async (t) => {
  const ageing = (await call(t, FIN, "/finance/reports/receivables")).body;
  assert.deepEqual(ageing.find((r: any) => r.customerId === "c1").sites, [{ id: "site1", name: "Acme Plant" }]);
  assert.deepEqual(ageing.find((r: any) => r.customerId === "c2"), undefined, "overpaid customer is not in the report");
  for (const r of ageing) assert.deepEqual(Object.keys(r).filter((k) => /phone|email|mobile|contact/i.test(k)), []);
});

test("site names do not loosen access to the ageing report or drill-down", async (t) => {
  for (const who of [OWNER, { ...FIN, vendorId: "v1" }, { ...FIN, customerId: "c1" }]) {
    assert.equal((await call(t, who, "/finance/drilldown?view=expenses")).status, 403, JSON.stringify(who));
  }
  assert.equal((await call(t, OWNER, "/finance/reports/receivables")).status, 403);
});
