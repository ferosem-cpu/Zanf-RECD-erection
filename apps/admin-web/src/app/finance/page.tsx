"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bar } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";
import { formatINR } from "@/lib/finance";
import { FinanceKpis, MonthRows, type FinanceSummary } from "@/components/drilldown/DashboardTiles";
import { chartClickTarget, financeHref, monthLabel } from "@/lib/dashboardDrilldown";

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend);

interface AgingRow { customerId: string; customerName: string; outstanding: string; current: string; days0_30: string; days31_60: string; days61_90: string; days90Plus: string; }
interface Monthly { month: string; revenue: string; expenses: string; }

export default function FinanceDashboardPage() {
  const { hasPermission } = useAuth();
  const canView = hasPermission("view_finance_dashboard");
  const router = useRouter();

  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [aging, setAging] = useState<AgingRow[]>([]);
  const [monthly, setMonthly] = useState<Monthly[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!canView) return;
    api<FinanceSummary>("/finance/summary").then(setSummary).catch((e) => setError(e instanceof Error ? e.message : "Failed"));
    api<AgingRow[]>("/finance/reports/receivables").then(setAging).catch(() => {});
    api<Monthly[]>("/finance/reports/monthly-revenue?months=12").then(setMonthly).catch(() => {});
  }, [canView]);

  if (!canView) return <p className="text-sm text-gray-500 p-4">You don&apos;t have access to the finance dashboard.</p>;
  if (error) return <p className="text-sm text-red-600 p-4">{error}</p>;
  if (!summary) return <p className="text-sm text-gray-500 p-4">Loading…</p>;

  const chartData = {
    labels: monthly.map((m) => monthLabel(m.month)),
    datasets: [
      { label: "Cash received", data: monthly.map((m) => parseFloat(m.revenue)), backgroundColor: "rgba(16,185,129,0.7)" },
      { label: "Expenses", data: monthly.map((m) => parseFloat(m.expenses)), backgroundColor: "rgba(239,68,68,0.6)" },
    ],
  };

  return (
    <div className="space-y-6 max-w-6xl" data-testid="finance-dashboard">
      <div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>Finance Dashboard</h1>
        <p className="mt-1 text-sm text-gray-500">Receivables, payables and cash flow at a glance. Tap any figure for details.</p>
      </div>

      <FinanceKpis summary={summary} />

      <div className="card min-w-0 p-4">
        <h2 className="text-sm font-semibold mb-3">Cash received vs expenses (last 12 months)</h2>
        <p className="text-xs text-gray-500 mb-3">Cash received includes customer advances and is not earned revenue.</p>
        <div className="h-64">
          <Bar
            data={chartData}
            options={{
              responsive: true,
              maintainAspectRatio: false,
              // The whole month column is the target, not just the thin bar.
              interaction: { mode: "index", intersect: false },
              plugins: { legend: { position: "bottom" } },
              onClick: (_event, elements) => {
                const hit = chartClickTarget(elements, monthly);
                if (hit) router.push(financeHref("month", { month: hit.month }));
              },
              onHover: (event, elements) => {
                const canvas = event.native?.target as HTMLElement | undefined;
                if (canvas) canvas.style.cursor = elements.length ? "pointer" : "default";
              },
            }}
          />
        </div>
        <div className="mt-4 border-t border-gray-100 pt-2">
          <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-1 text-[0.625rem] font-semibold uppercase tracking-wider text-gray-400">
            <span>Month</span>
            <span className="text-right">Received</span>
            <span className="w-28 text-right">Expenses</span>
          </div>
          <MonthRows months={monthly} />
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="px-4 py-3 border-b">
          <h2 className="text-sm font-semibold">Receivables aging</h2>
        </div>
        <div className="table-scroll">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wider text-gray-500">
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3 text-right">Current</th>
                <th className="px-4 py-3 text-right">0–30</th>
                <th className="px-4 py-3 text-right">31–60</th>
                <th className="px-4 py-3 text-right">61–90</th>
                <th className="px-4 py-3 text-right">90+</th>
                <th className="px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {aging.map((r) => (
                <tr key={r.customerId}>
                  <td className="px-4 py-3">
                    <Link href={financeHref("receivables", { customerId: r.customerId })} className="record-link">{r.customerName}</Link>
                  </td>
                  <td className="px-4 py-3 text-right">{formatINR(r.current)}</td>
                  <td className="px-4 py-3 text-right">{formatINR(r.days0_30)}</td>
                  <td className="px-4 py-3 text-right">{formatINR(r.days31_60)}</td>
                  <td className="px-4 py-3 text-right">{formatINR(r.days61_90)}</td>
                  <td className="px-4 py-3 text-right">{formatINR(r.days90Plus)}</td>
                  <td className="px-4 py-3 text-right font-semibold">{formatINR(r.outstanding)}</td>
                </tr>
              ))}
              {aging.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-gray-400">No outstanding receivables.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
