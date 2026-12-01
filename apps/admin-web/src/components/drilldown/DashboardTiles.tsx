import * as React from "react";
import Link from "next/link";
import {
  PHASE_LABEL, PHASE_COLOR, complaintColor, complaintStatusHref, financeHref, monthLabel, phaseHref, pretty, type FinanceView,
} from "@/lib/dashboardDrilldown";
import { formatINR } from "@/lib/finance";

// The clickable pieces of both dashboards. Every number is a real link, so it works with a
// finger, a keyboard, "open in new tab" and browser Back.

function Chevron() {
  return (
    <svg className="drill-chevron" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
    </svg>
  );
}

export function PhaseCards({ counts, icons }: { counts: Record<string, number>; icons?: Record<string, React.ReactNode> }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-3.5">
      {Object.entries(counts).map(([phase, count]) => {
        const color = PHASE_COLOR[phase] ?? "#0F4C81";
        return (
          <Link key={phase} href={phaseHref(phase)} className="kpi-tile drill-tile" data-testid={`phase-card-${phase}`} style={{ borderTopColor: color }}>
            <div className="flex items-start justify-between">
              <div className="kpi-tile-icon" style={{ background: `${color}1a`, color }}>{icons?.[phase]}</div>
              <Chevron />
            </div>
            <div className="kpi-tile-value">{count}</div>
            <div className="kpi-tile-label">{PHASE_LABEL[phase] ?? phase}</div>
          </Link>
        );
      })}
    </div>
  );
}

function BarRow({ href, label, count, max, color, testId }: { href: string; label: string; count: number; max: number; color: string; testId: string }) {
  return (
    <li>
      <Link href={href} className="drill-row" data-testid={testId} aria-label={`${label}: ${count}`}>
        <span className="w-28 shrink-0 text-xs leading-tight text-gray-600">{label}</span>
        <span className="drill-track">
          <span className="drill-fill" style={{ width: `${max ? (count / max) * 100 : 0}%`, background: color }} />
        </span>
        <span className={`w-8 shrink-0 text-right text-sm font-semibold tabular-nums ${count ? "text-gray-900" : "text-gray-400"}`}>{count}</span>
        <Chevron />
      </Link>
    </li>
  );
}

export function PhaseBars({ counts }: { counts: Record<string, number> }) {
  const max = Math.max(0, ...Object.values(counts));
  return (
    <ul className="space-y-1" data-testid="phase-bars">
      {Object.entries(counts).map(([phase, count]) => (
        <BarRow key={phase} testId={`phase-bar-${phase}`} href={phaseHref(phase)} label={PHASE_LABEL[phase] ?? phase} count={count} max={max} color={PHASE_COLOR[phase] ?? "#0F4C81"} />
      ))}
    </ul>
  );
}

export function ComplaintStatusRows({ counts }: { counts: Record<string, number> }) {
  const max = Math.max(0, ...Object.values(counts));
  return (
    <ul className="space-y-1" data-testid="complaint-status-rows">
      {Object.entries(counts).map(([status, count]) => (
        <BarRow key={status} testId={`complaint-status-${status}`} href={complaintStatusHref(status)} label={pretty(status)} count={count} max={max} color={complaintColor(status)} />
      ))}
    </ul>
  );
}

export interface FinanceSummary {
  outstandingReceivables: string;
  outstandingPayables: string;
  receivedThisMonth: string;
  overdueInvoiceCount: number;
  overdueInvoiceValue: string;
  expensesThisMonth: string;
}

export function FinanceKpis({ summary }: { summary: FinanceSummary }) {
  const warn = summary.overdueInvoiceCount > 0;
  const cards: { label: string; value: string; view: FinanceView; cls?: string }[] = [
    { label: "Outstanding receivables", value: formatINR(summary.outstandingReceivables), view: "receivables", cls: "text-[var(--theme-accent)]" },
    { label: "Outstanding payables", value: formatINR(summary.outstandingPayables), view: "payables" },
    { label: "Received this month", value: formatINR(summary.receivedThisMonth), view: "received" },
    { label: "Expenses this month", value: formatINR(summary.expensesThisMonth), view: "expenses" },
    { label: "Overdue invoices", value: String(summary.overdueInvoiceCount), view: "overdue" },
    { label: "Overdue value", value: formatINR(summary.overdueInvoiceValue), view: "overdue", cls: warn ? "text-red-600" : undefined },
  ];
  return (
    <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
      {cards.map((c) => (
        <Link key={c.label} href={financeHref(c.view)} className="kpi-tile drill-tile min-w-0" data-testid={`finance-kpi-${c.label.toLowerCase().replaceAll(" ", "-")}`}>
          <div className="flex items-start justify-between gap-1">
            <p className="text-xs text-gray-500">{c.label}</p>
            <Chevron />
          </div>
          <p className={`mt-1 break-words text-base sm:text-xl font-semibold tabular-nums ${c.cls ?? "text-gray-900"}`}>{c.value}</p>
        </Link>
      ))}
    </div>
  );
}

/** The chart's data as tappable rows, newest month first. */
export function MonthRows({ months }: { months: { month: string; revenue: string; expenses: string }[] }) {
  if (months.length === 0) return <p className="py-4 text-center text-sm text-gray-400">No monthly figures yet.</p>;
  return (
    <ul className="divide-y divide-gray-100" data-testid="month-rows">
      {[...months].reverse().map((m) => (
        <li key={m.month} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 text-xs">
          <Link href={financeHref("month", { month: m.month })} className="drill-cell font-medium text-gray-700" data-testid={`month-${m.month}`}>
            {monthLabel(m.month)}
          </Link>
          <Link href={financeHref("received", { month: m.month })} className="drill-cell justify-end tabular-nums text-emerald-700" aria-label={`Cash received in ${monthLabel(m.month)}`}>
            {formatINR(m.revenue)}
          </Link>
          <Link href={financeHref("expenses", { month: m.month })} className="drill-cell w-28 justify-end tabular-nums text-red-600" aria-label={`Expenses in ${monthLabel(m.month)}`}>
            {formatINR(m.expenses)}
          </Link>
        </li>
      ))}
    </ul>
  );
}
