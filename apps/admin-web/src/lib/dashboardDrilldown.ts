// Where every dashboard number leads, and which record links a user may follow.
import { SITC_PHASE, COMPLAINT_STATUS } from "@recd/shared";
import { canAccessPath } from "./routeAccess";

export const PHASE_LABEL: Record<string, string> = {
  SUPPLY: "Supply",
  INSTALLATION: "Installation",
  TESTING: "Testing",
  COMMISSIONING: "Commissioning",
};

export const PHASE_COLOR: Record<string, string> = {
  SUPPLY: "#0F4C81",
  INSTALLATION: "#F58220",
  TESTING: "#D97706",
  COMMISSIONING: "#22C55E",
};

export function complaintColor(status: string): string {
  if (status === "resolved" || status === "closed") return "#22C55E";
  if (status === "escalated") return "#E24B4A";
  return "#F58220";
}

export function pretty(s: string): string {
  return s.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export const phaseHref = (phase: string) => `/dashboard/sites?phase=${encodeURIComponent(phase)}`;
export const complaintStatusHref = (status: string) => `/dashboard/complaints?status=${encodeURIComponent(status)}`;

export const parsePhase = (v: string | null | undefined): string | null => Object.values(SITC_PHASE).find((p) => p === v) ?? null;
export const parseComplaintStatus = (v: string | null | undefined): string | null => Object.values(COMPLAINT_STATUS).find((s) => s === v) ?? null;

export const FINANCE_VIEWS = ["receivables", "payables", "overdue", "received", "expenses", "month"] as const;
export type FinanceView = (typeof FINANCE_VIEWS)[number];

export const FINANCE_VIEW_TITLE: Record<FinanceView, string> = {
  receivables: "Outstanding receivables",
  payables: "Outstanding payables",
  overdue: "Overdue invoices",
  received: "Cash received",
  expenses: "Expenses",
  month: "Cash received and expenses",
};

export const FINANCE_EMPTY: Record<Exclude<FinanceView, "month">, string> = {
  receivables: "No outstanding receivables.",
  payables: "No outstanding payables.",
  overdue: "No overdue invoices.",
  received: "No cash received in this period.",
  expenses: "No expenses in this period.",
};

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function financeHref(view: FinanceView, opts: { month?: string; customerId?: string } = {}): string {
  const q = new URLSearchParams({ view });
  if (opts.month) q.set("month", opts.month);
  if (opts.customerId) q.set("customerId", opts.customerId);
  return `/finance/details?${q}`;
}

export function parseFinanceQuery(params: { get(name: string): string | null }): { view: FinanceView; month?: string; customerId?: string } | null {
  const view = FINANCE_VIEWS.find((v) => v === params.get("view"));
  if (!view) return null;
  const month = params.get("month") ?? undefined;
  if (month !== undefined && !MONTH_RE.test(month)) return null;
  if (view === "month" && !month) return null;
  return { view, month, customerId: params.get("customerId") ?? undefined };
}

/** API paths a finance detail page reads: the month view needs both series. */
export function financeApiPaths(q: { view: FinanceView; month?: string; customerId?: string }): string[] {
  const views = q.view === "month" ? ["received", "expenses"] : [q.view];
  return views.map((view) => {
    const p = new URLSearchParams({ view });
    if (q.month) p.set("month", q.month);
    if (q.customerId) p.set("customerId", q.customerId);
    return `/finance/drilldown?${p}`;
  });
}

/** "2026-11" -> "Nov 2026". */
export function monthLabel(month: string): string {
  if (!MONTH_RE.test(month)) return month;
  return new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

export interface SiteRef { id: string; name: string | null }
export const MAX_LISTED_SITES = 3;
export const NO_SITE_LABEL = "No site";

/** How a record's sites read: none -> "No site", a few -> their names, many -> "Multiple sites (N)". */
export function siteSummary(sites: readonly SiteRef[] | null | undefined): { kind: "none" | "list" | "many"; text: string } {
  const n = sites?.length ?? 0;
  if (n === 0) return { kind: "none", text: NO_SITE_LABEL };
  if (n > MAX_LISTED_SITES) return { kind: "many", text: `Multiple sites (${n})` };
  return { kind: "list", text: sites!.map((s) => s.name || "Unnamed site").join(", ") };
}

export type SiteSource = "linked" | "description" | "none";

export interface SiteDisplay { kind: "none" | "hint" | "list" | "many"; text: string; fromDescription: boolean }

/** siteSummary plus the provenance. A payload without `siteSource` (older API) is treated as linked;
 *  no sites with a hint shows the description snippet instead of "No site". */
export function siteDisplay(sites: readonly SiteRef[] | null | undefined, source?: SiteSource | null, hint?: string | null): SiteDisplay {
  const s = siteSummary(sites);
  if (s.kind === "none") {
    const h = (hint ?? "").trim();
    return h ? { kind: "hint", text: h, fromDescription: false } : { ...s, fromDescription: false };
  }
  return { ...s, fromDescription: source === "description" };
}

/** The href if the user can open that page, else null (render plain text). */
export function allowedHref(permissions: readonly string[], href: string): string | null {
  return canAccessPath(permissions, href.split("?")[0]) ? href : null;
}

/** The existing page for one money record. Receipts and expenses have no page of their own,
 *  so their list page is opened with the record picked out (?focus=). */
export function financeRecordHref(kind: "invoice" | "bill" | "payment" | "expense", id: string): string {
  const key = encodeURIComponent(id);
  if (kind === "invoice") return `/invoices/${key}`;
  if (kind === "bill") return `/finance/vendor-invoices/${key}`;
  if (kind === "payment") return `/finance/payments?focus=${key}`;
  return `/expenses?focus=${key}`;
}

/** Month of the chart column that was clicked, if any. */
export function chartClickTarget<T>(elements: { index: number }[], items: T[]): T | null {
  return elements.length ? items[elements[0].index] ?? null : null;
}
