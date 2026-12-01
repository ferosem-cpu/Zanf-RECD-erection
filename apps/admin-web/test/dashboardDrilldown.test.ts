import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as lib from "../src/lib/dashboardDrilldown";
import { canAccessPath } from "../src/lib/routeAccess";
import { ComplaintStatusRows, FinanceKpis, MonthRows, PhaseBars, PhaseCards } from "../src/components/drilldown/DashboardTiles";
import { ComplaintList, FinanceList, SiteList, type FinanceItem } from "../src/components/drilldown/RecordList";

const OWNER = ["view_dashboard", "view_finance_dashboard", "view_site_status", "view_complaints_overview", "manage_invoices", "record_payments", "manage_expenses", "approve_vendor_invoice"];
// Finance dashboard access only: no right to open any individual money record.
const VIEWER = ["view_finance_dashboard"];

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el).replaceAll("&amp;", "&");
const hrefs = (markup: string) => [...markup.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const PHASES = { SUPPLY: 8, INSTALLATION: 4, TESTING: 1, COMMISSIONING: 14 };

test("each phase card and phase bar opens that phase's sites", () => {
  const expected = Object.keys(PHASES).map((p) => `/dashboard/sites?phase=${p}`);
  assert.deepEqual(hrefs(html(h(PhaseCards, { counts: PHASES }))), expected);
  assert.deepEqual(hrefs(html(h(PhaseBars, { counts: PHASES }))), expected);
});

test("each complaint status row opens that status, including empty ones", () => {
  assert.deepEqual(hrefs(html(h(ComplaintStatusRows, { counts: { open: 2, closed: 0 } }))), [
    "/dashboard/complaints?status=open", "/dashboard/complaints?status=closed",
  ]);
});

test("each finance card opens its own list", () => {
  const markup = html(h(FinanceKpis, { summary: { outstandingReceivables: "1", outstandingPayables: "2", receivedThisMonth: "3", expensesThisMonth: "4", overdueInvoiceCount: 5, overdueInvoiceValue: "6" } }));
  assert.deepEqual(hrefs(markup), ["receivables", "payables", "received", "expenses", "overdue", "overdue"].map((v) => `/finance/details?view=${v}`));
});

test("each chart month opens the month, its receipts or its expenses, newest first", () => {
  const markup = html(h(MonthRows, { months: [{ month: "2026-10", revenue: "1", expenses: "2" }, { month: "2026-11", revenue: "3", expenses: "4" }] }));
  assert.deepEqual(hrefs(markup).slice(0, 3), [
    "/finance/details?view=month&month=2026-11", "/finance/details?view=received&month=2026-11", "/finance/details?view=expenses&month=2026-11",
  ]);
  assert.equal(hrefs(markup).length, 6);
});

test("a chart click maps to the clicked column; a click on nothing does nothing", () => {
  assert.equal(lib.chartClickTarget([{ index: 1 }], ["a", "b"]), "b");
  assert.equal(lib.chartClickTarget([], ["a", "b"]), null);
});

test("query strings are validated; the month view reads both series", () => {
  const q = (s: string) => lib.parseFinanceQuery(new URLSearchParams(s));
  assert.deepEqual(lib.financeApiPaths(q("view=month&month=2026-11")!), [
    "/finance/drilldown?view=received&month=2026-11", "/finance/drilldown?view=expenses&month=2026-11",
  ]);
  assert.deepEqual(lib.financeApiPaths(q("view=receivables&customerId=c1")!), ["/finance/drilldown?view=receivables&customerId=c1"]);
  for (const bad of ["", "view=all", "view=month", "view=received&month=2026-13"]) assert.equal(q(bad), null, bad);
  assert.equal(lib.parsePhase("SUPPLY"), "SUPPLY");
  assert.equal(lib.parsePhase("supply"), null);
  assert.equal(lib.parseComplaintStatus("in_progress"), "in_progress");
  assert.equal(lib.parseComplaintStatus("<x>"), null);
});

test("drill-down routes inherit the parent dashboard's route permission", () => {
  assert.equal(canAccessPath(["view_finance_dashboard"], "/finance/details"), true);
  assert.equal(canAccessPath(["view_dashboard", "manage_invoices"], "/finance/details"), false);
  assert.equal(canAccessPath(["view_dashboard"], "/dashboard/sites"), true);
  assert.equal(canAccessPath(["view_site_status", "view_finance_dashboard"], "/dashboard/sites"), false);
  assert.equal(canAccessPath(["view_site_status"], "/dashboard/complaints"), false);
});

const money = (kind: FinanceItem["kind"], id: string): FinanceItem => ({
  id, kind, title: `${kind}-title`, party: "Acme", amount: "100", total: "100", date: "2026-11-01T00:00:00Z", dueDate: null, status: "issued",
  siteId: "s1", siteName: "Plant", orderNumber: "ORD-1", invoices: kind === "payment" ? [{ id: "i9", invoiceNumber: "INV-9" }] : undefined,
});
const ROWS = (["invoice", "bill", "payment", "expense"] as const).map((k, i) => money(k, `r${i}`));

test("money rows link to the individual record pages for a user who may open them", () => {
  const markup = html(h(FinanceList, { rows: ROWS, perms: OWNER, empty: "none" }));
  for (const href of ["/invoices/r0", "/finance/vendor-invoices/r1", "/finance/payments?focus=r2", "/invoices/i9", "/expenses?focus=r3", "/sites/s1"]) {
    assert.ok(hrefs(markup).includes(href), href);
  }
  for (const text of ["Acme", "ORD-1", "Plant", "₹100.00", "No due date"]) assert.ok(markup.includes(text), text);
});

test("without permission for the target page the row shows text only", () => {
  const markup = html(h(FinanceList, { rows: ROWS, perms: VIEWER, empty: "none" }));
  assert.deepEqual(hrefs(markup), []);
  assert.ok(markup.includes("invoice-title") && markup.includes("INV-9"));
});

test("site and complaint rows link to the site and the ticket", () => {
  const sites = html(h(SiteList, { perms: OWNER, empty: "none", sites: [{ id: "s1", siteName: "Plant", orderNumber: "ORD-1", customerName: "Acme", stage: "Delivered", engineer: null, vendor: null, updatedAt: "2026-11-01T00:00:00Z", archived: true }] }));
  assert.deepEqual([...new Set(hrefs(sites))], ["/sites/s1"]);
  assert.ok(sites.includes("Archived") && sites.includes("Delivered"));
  const complaint = { id: "t1", ticketNumber: "CMP-1", category: "noise", severity: "low", status: "open", createdAt: "2026-11-01T00:00:00Z", assignedTo: null, siteId: "s1", siteName: "Plant", orderNumber: "ORD-1", customerName: "Acme" };
  assert.deepEqual(hrefs(html(h(ComplaintList, { perms: OWNER, empty: "none", complaints: [complaint] }))), ["/complaints?open=t1", "/sites/s1"]);
  assert.deepEqual(hrefs(html(h(ComplaintList, { perms: ["view_dashboard"], empty: "none", complaints: [complaint] }))), []);
});

test("empty lists say so", () => {
  assert.ok(html(h(SiteList, { sites: [], perms: OWNER, empty: "No sites are in the Testing phase." })).includes("No sites are in the Testing phase."));
  assert.ok(html(h(ComplaintList, { complaints: [], perms: OWNER, empty: "No open complaints." })).includes("No open complaints."));
  assert.ok(html(h(FinanceList, { rows: [], perms: OWNER, empty: lib.FINANCE_EMPTY.overdue })).includes("No overdue invoices."));
  assert.ok(html(h(MonthRows, { months: [] })).includes("No monthly figures yet."));
});

// Layout cannot be measured in node:test; these pin the rules that keep content clear of the
// bottom nav and chat button (checked visually in a browser as well).
test("page padding and chat button position keep content clear of the bottom nav", () => {
  const src = (p: string) => fs.readFileSync(path.join(__dirname, "../src", p), "utf8").replaceAll("\r\n", "\n");
  const css = src("app/globals.css");
  // main.app-main, not .app-main: it must outrank Tailwind's later sm:p-6 / lg:p-8.
  assert.match(css, /^main\.app-main \{\n  padding-bottom: calc\(10rem \+ env\(safe-area-inset-bottom/m);
  assert.match(css, /@media \(max-width: 1023px\) \{\n  \.bottom-nav ~ \.chat-fab \{\n    bottom: calc\(5\.25rem/);
  assert.match(src("components/AuthGuard.tsx"), /<main className="app-main /);
  assert.doesNotMatch(src("components/AuthGuard.tsx"), /pb-24/);
  assert.match(src("components/AgentChatBubble.tsx"), /className="chat-fab fixed right-5 /);
  assert.match(src("app/layout.tsx"), /viewportFit: "cover"/);
});
