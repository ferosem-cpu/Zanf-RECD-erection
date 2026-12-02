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
import { SiteMatcher, makeSnippet, type SiteCandidate } from "../src/services/siteFromDescription";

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

async function call(t: TestContext, who: Who, path: string, over: Record<string, any[]> = {}) {
  const replace = (key: string, value: unknown) => {
    const original = Object.getOwnPropertyDescriptor(prisma, key);
    Object.defineProperty(prisma, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(prisma, key, original); else Reflect.deleteProperty(prisma, key); });
  };
  replace("user", { findUnique: async () => ({ id: "u1", isActive: true, customerId: who.customerId ?? null, vendorId: who.vendorId ?? null, vendor: who.vendorId ? { status: "approved" } : null, role: { key: "owner_admin", permissions: who.perms.map((key) => ({ permission: { key } })) } }) });
  for (const [model, rows] of Object.entries({ ...FIXTURE, ...over })) {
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

// ---- Display-time site fallback from descriptions (synthetic names only; nothing is ever written) ----

const cand = (id: string, companyName: string | null, address: string | null, customerId: string | null, locationName: string | null = null): SiteCandidate => ({ id, companyName, address, locationName, customerId });

test("matcher: unique long name, whole word only, shared short code never matches by itself", () => {
  const m = new SiteMatcher([
    cand("s1", "Northwind Foods", "Plot 4, Industrial Area, Sampleton", "c1"),
    cand("s2", "XYZ", "Hill Road, Rivertown", "c1"),
    cand("s3", "XYZ", "Lake Road, Mapleford", "c1"),
    cand("s4", "Orion Textiles", "Pinecrest", "c2"),
    cand("s5", "Delta", "Quarry Lane, Stonebridge", "c2"),
  ]);
  const c1 = (text: string) => m.infer([text], { customerId: "c1", customerName: "Acme Corp" }, [text]);
  const ids = (r: { sites: { id: string }[] }) => r.sites.map((s) => s.id);
  assert.deepEqual(ids(c1("Supply for NORTHWIND   foods, 250 kVA")), ["s1"], "case and whitespace are normalised");
  assert.deepEqual(ids(c1("Northwindsor Bakery")), [], "whole word only");
  assert.deepEqual(ids(c1("XYZ Rivertown 500 kVA")), ["s2"], "place token resolves the shared code");
  assert.deepEqual(ids(c1("XYZ Mapleford 500 kVA")), ["s3"]);
  assert.deepEqual(ids(c1("XYZ 500 kVA")), [], "short shared code alone must not match");
  assert.deepEqual(ids(c1("Industrial Area, Plot 4 near the road")), [], "stopwords and numbers are not tokens");
  assert.deepEqual(ids(c1("Rivertown and Mapleford sets")), ["s2", "s3"], "two unique matches = several sites, not a pick");
  assert.deepEqual(ids(c1("Orion Textiles Pinecrest")), [], "no cross-customer match");
  assert.deepEqual(ids(m.infer(["Delta Stonebridge"], { customerId: "c2", customerName: "Zeta" }, [])), ["s5"], "a 5-letter unique name is fine for an invoice");
});

test("matcher: shared names, longer name wins, customer's own name is not a place", () => {
  const m = new SiteMatcher([
    cand("d1", "Duplicate Works", "Westfield", "c1"), cand("d2", "Duplicate Works", "Eastfield", "c1"),
    cand("p1", "Acme Plant", "Greenhill", "c1"), cand("p2", "Acme Plant 2", "Redhill", "c1"),
    cand("o1", "Mercury Foods", "Springfield Depot", "c1"),
  ]);
  const ids = (text: string, name = "Acme Corp") => m.infer([text], { customerId: "c1", customerName: name }, []).sites.map((s) => s.id);
  assert.deepEqual(ids("Duplicate Works service"), [], "a name shared by two sites of one customer never matches");
  assert.deepEqual(ids("Duplicate Works Westfield"), ["d1"], "...but its place token does");
  assert.deepEqual(ids("Acme Plant 2 erection"), ["p2"], "longer matched name preferred over the one inside it");
  assert.deepEqual(ids("Acme Plant erection"), ["p1"]);
  assert.deepEqual(ids("Springfield works", "Springfield Holdings"), [], "token equal to the invoice customer's own name is ignored");
  assert.deepEqual(ids("Springfield works"), ["o1"]);
});

test("matcher: bills and expenses need a globally unique name of 6+ characters", () => {
  const m = new SiteMatcher([cand("g1", "Kestrel Engineering", "Hilltop", "c1"), cand("g2", "Delta", "Valley", "c2"), cand("g3", "Banyan", "Riverside", null), cand("g4", "Banyan", "Lakeside", "c2")]);
  const g = (text: string) => m.infer([text], null, [text]);
  assert.deepEqual(g("Annual service, Kestrel Engineering").sites.map((s) => s.id), ["g1"]);
  assert.deepEqual(g("Delta compressor spares").sites, [], "short name never matches globally");
  assert.deepEqual(g("Hilltop visit").sites, [], "no address tokens for bills");
  assert.deepEqual(g("Banyan visit").sites, [], "a name shared by two sites is not unique");
  assert.deepEqual([g("Delta compressor spares").siteSource, g("Delta compressor spares").siteHint], ["none", "Delta compressor spares"]);
});

test("snippet: first useful line, trimmed, ellipsised; null when no text", () => {
  assert.equal(makeSnippet(["", "  ", "Line one\nline two"]), "Line one");
  assert.equal(makeSnippet([null, "  \n Notes   here "]), "Notes here");
  const long = makeSnippet(["x".repeat(200)])!;
  assert.ok(long.length <= 80 && long.endsWith("…"));
  assert.equal(makeSnippet([null, undefined, ""]), null);
});

const dSite = (id: string, companyName: string, address: string, customerId: string | null) => ({ id, companyName, address, customerLocation: null, order: customerId ? { customerId } : null });
const DESC_SITES = [
  dSite("sA", "Northwind Foods", "Plot 4, Industrial Area, Sampleton", "c1"),
  dSite("sB", "XYZ", "Hill Road, Rivertown", "c1"),
  dSite("sC", "XYZ", "Lake Road, Mapleford", "c1"),
  dSite("sK", "Kestrel Engineering", "Hilltop", "c2"),
  dSite("sD", "Delta", "Valley", "c2"),
];
const line = (description: string, sortOrder = 0) => ({ description, sortOrder });
const dinv = (id: string, customerId: string, lineItems: any[], extra: any = {}) => ({
  id, invoiceNumber: id.toUpperCase(), docType: "tax_invoice", status: "issued", total: D(100), issueDate: daysAgo(30), dueDate: null,
  customerId, customer: { name: customerId === "c1" ? "Acme Corp" : "Zeta Ltd" }, order: null, notes: null, lineItems, paymentAllocations: [], creditNotes: [], ...extra,
});
const DESC_INVOICES = [
  dinv("i1", "c1", [line("Packing line for Northwind Foods 250 kVA")]),
  dinv("i2", "c1", [line("XYZ Rivertown 500 kVA")]),
  dinv("i3", "c1", [line("XYZ 250 kVA service")]),
  dinv("i4", "c2", [line("Northwind Foods supply")]),
  dinv("i5", "c1", [line("Rivertown and Mapleford DG sets")]),
  dinv("i6", "c1", [line("Rivertown erection")], { order: { orderNumber: "ORD-9", site: { id: "sA", companyName: "Northwind Foods" } } }),
  dinv("i7", "c1", [], { notes: "Against proforma PI/1" }),
  dinv("i8", "c1", []),
];
const DESC_FIXTURE = {
  site: DESC_SITES, invoice: DESC_INVOICES,
  bill: [
    { id: "b1", billNumber: "B-1", status: "approved", total: D(10), billDate: daysAgo(5), dueDate: null, notes: null, lineItems: [line("Annual service Kestrel Engineering")], supplier: { name: "Steel Co" }, payments: [], allocations: [] },
    { id: "b2", billNumber: "B-2", status: "approved", total: D(10), billDate: daysAgo(5), dueDate: null, notes: null, lineItems: [line("Delta compressor spares")], supplier: { name: "Steel Co" }, payments: [], allocations: [] },
    { id: "b3", billNumber: "B-3", status: "approved", total: D(10), billDate: daysAgo(5), dueDate: null, notes: "Kestrel Engineering", lineItems: [line("Spares")], supplier: { name: "Steel Co" }, payments: [], allocations: [{ site: { id: "sD", companyName: "Delta" }, order: null }] },
  ],
  expense: [
    { id: "e1", description: "Crane hire at Kestrel Engineering", amount: D(5), expenseDate: thisMonth, method: "cash", category: { label: "Hire" }, site: null },
    { id: "e2", description: "Delta fuel", amount: D(5), expenseDate: thisMonth, method: "cash", category: { label: "Fuel" }, site: null },
    { id: "e3", description: "Kestrel Engineering tea", amount: D(5), expenseDate: thisMonth, method: "cash", category: { label: "Misc" }, site: { id: "sD", companyName: "Delta", order: { orderNumber: "O" } } },
    { id: "e4", description: "", amount: D(5), expenseDate: thisMonth, method: "cash", category: { label: "Misc" }, site: null },
  ],
  paymentReceived: [
    { id: "r1", amount: D(50), tdsAmount: D(0), method: "upi", reference: "UTR9", receivedDate: thisMonth, customerId: "c1", customer: { name: "Acme Corp" }, notes: null, invoice: null,
      allocations: [{ invoice: { id: "i1", invoiceNumber: "I1", notes: null, lineItems: [line("Packing line for Northwind Foods 250 kVA")], order: null } }] },
    { id: "r2", amount: D(50), tdsAmount: D(0), method: "upi", reference: "UTR10", receivedDate: thisMonth, customerId: "c2", customer: { name: "Zeta Ltd" }, notes: null, invoice: { notes: null, lineItems: [line("Northwind Foods supply")], order: null }, allocations: [] },
  ],
};
const field = (rows: any[], id: string) => { const r = rows.find((x) => x.id === id); assert.ok(r, id); return [r.siteSource, r.sites.map((s: any) => s.id), r.siteHint, r.siteId, r.siteName]; };

test("receivables: inferred from lines, only 'description' when inferred, linked untouched, snippet instead of nothing", async (t) => {
  const rows = (await call(t, FIN, "/finance/drilldown?view=receivables", DESC_FIXTURE)).body.rows as any[];
  assert.deepEqual(field(rows, "i1"), ["description", ["sA"], null, "sA", "Northwind Foods"], "unique long name from a line");
  assert.deepEqual(field(rows, "i2"), ["description", ["sB"], null, "sB", "XYZ"], "place token when several sites share a short code");
  assert.deepEqual(field(rows, "i3"), ["none", [], "XYZ 250 kVA service", null, null], "shared short code alone does not match");
  assert.deepEqual(field(rows, "i4"), ["none", [], "Northwind Foods supply", null, null], "no cross-customer match");
  assert.deepEqual(field(rows, "i5"), ["description", ["sB", "sC"], null, "sB", "XYZ"], "several safe matches stay several");
  assert.deepEqual(field(rows, "i6"), ["linked", ["sA"], null, "sA", "Northwind Foods"], "a linked site is authoritative and not marked");
  assert.deepEqual(field(rows, "i7"), ["none", [], "Against proforma PI/1", null, null], "notes when there are no lines");
  assert.deepEqual(field(rows, "i8"), ["none", [], null, null, null], "no text at all: no hint");
});

test("inference never changes money, and the 'overdue' view uses it too", async (t) => {
  const plain = (await call(t, FIN, "/finance/drilldown?view=receivables")).body;
  const withDesc = (await call(t, FIN, "/finance/drilldown?view=receivables", DESC_FIXTURE)).body;
  assert.equal(num(withDesc.total), 800, "8 open invoices of 100");
  assert.equal(num(plain.total), 1450, "existing fixture untouched");
  const overdue = (await call(t, FIN, "/finance/drilldown?view=overdue", { ...DESC_FIXTURE, invoice: [dinv("o1", "c1", [line("Northwind Foods")], { dueDate: daysAgo(10) })] })).body.rows;
  assert.deepEqual(field(overdue, "o1").slice(0, 2), ["description", ["sA"]]);
});

test("bills and expenses: only a globally unique name of 6+ characters; a short name shows the snippet", async (t) => {
  const bills = (await call(t, FIN, "/finance/drilldown?view=payables", DESC_FIXTURE)).body.rows as any[];
  assert.deepEqual(field(bills, "b1"), ["description", ["sK"], null, "sK", "Kestrel Engineering"]);
  assert.deepEqual(field(bills, "b2"), ["none", [], "Delta compressor spares", null, null], "short global name is not matched");
  assert.deepEqual(field(bills, "b3"), ["linked", ["sD"], null, "sD", "Delta"], "an allocation link wins over text");
  const exp = (await call(t, FIN, "/finance/drilldown?view=expenses", DESC_FIXTURE)).body.rows as any[];
  assert.deepEqual(field(exp, "e1"), ["description", ["sK"], null, "sK", "Kestrel Engineering"]);
  assert.deepEqual(field(exp, "e2"), ["none", [], "Delta fuel", null, null]);
  assert.deepEqual(field(exp, "e3"), ["linked", ["sD"], null, "sD", "Delta"]);
  assert.deepEqual(field(exp, "e4"), ["none", [], null, null, null]);
});

test("receipts follow their invoices' text in the receipt's customer scope", async (t) => {
  const rows = (await call(t, FIN, "/finance/drilldown?view=received", DESC_FIXTURE)).body.rows as any[];
  assert.deepEqual(field(rows, "r1"), ["description", ["sA"], null, "sA", "Northwind Foods"]);
  assert.deepEqual(field(rows, "r2"), ["none", [], "Northwind Foods supply", null, null], "legacy invoice link, other customer: no match");
});

test("ageing rows use the same inference on the open invoices behind the balance", async (t) => {
  const ageing = (await call(t, FIN, "/finance/reports/receivables", DESC_FIXTURE)).body as any[];
  const c1 = ageing.find((r) => r.customerId === "c1");
  // c1 has one linked invoice (i6), so its row stays linked and shows only that site.
  assert.deepEqual([c1.siteSource, c1.sites.map((s: any) => s.id), c1.siteHint], ["linked", ["sA"], null]);
  const c2 = ageing.find((r) => r.customerId === "c2");
  assert.deepEqual([c2.siteSource, c2.sites, c2.siteHint], ["none", [], "Northwind Foods supply"]);
  const open = (await call(t, FIN, "/finance/reports/receivables", { ...DESC_FIXTURE, invoice: DESC_INVOICES.filter((i) => ["i1", "i2", "i3"].includes(i.id)) })).body as any[];
  assert.deepEqual([open[0].siteSource, open[0].sites.map((s: any) => s.id)], ["description", ["sA", "sB"]], "united across invoices");
  for (const r of ageing) assert.deepEqual(Object.keys(r).filter((k) => /phone|email|mobile|contact/i.test(k)), []);
});

test("site inference does not loosen access: customers, vendors and non-finance roles still get 403", async (t) => {
  for (const view of ["receivables", "payables", "received", "expenses"]) {
    for (const who of [OWNER, { ...FIN, vendorId: "v1" }, { ...FIN, customerId: "c1" }]) {
      assert.equal((await call(t, who, `/finance/drilldown?view=${view}`, DESC_FIXTURE)).status, 403, `${view} ${JSON.stringify(who)}`);
    }
  }
});

test("the ageing report refuses vendor and customer accounts even with the finance permission", async (t) => {
  for (const over of [{}, DESC_FIXTURE]) {
    for (const who of [{ ...FIN, vendorId: "v1" }, { ...FIN, customerId: "c1" }]) {
      assert.equal((await call(t, who, "/finance/reports/receivables", over)).status, 403, JSON.stringify(who));
    }
  }
});

test("matcher: a distinctive company-name word alone matches under the token rule (deliberate, see report)", () => {
  const m = new SiteMatcher([cand("s1", "Northwind Foods", "Sampleton", "c1")]);
  assert.deepEqual(m.infer(["Foods supply"], { customerId: "c1", customerName: "Acme Corp" }, []).sites.map((s) => s.id), ["s1"]);
});
