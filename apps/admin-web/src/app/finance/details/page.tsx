"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthContext";
import { DrillHeader } from "@/components/drilldown/DrillHeader";
import { EmptyState, FinanceList, type FinanceItem } from "@/components/drilldown/RecordList";
import { useApiData } from "@/components/drilldown/useApiData";
import { FINANCE_EMPTY, FINANCE_VIEW_TITLE, financeApiPaths, monthLabel, parseFinanceQuery, type FinanceView } from "@/lib/dashboardDrilldown";
import { formatINR } from "@/lib/finance";

interface Drilldown { view: Exclude<FinanceView, "month">; month: string | null; count: number; total: string; rows: FinanceItem[] }

function FinanceDetails() {
  const query = parseFinanceQuery(useSearchParams());
  const { user, hasPermission } = useAuth();
  const canView = hasPermission("view_finance_dashboard");
  const { data, error } = useApiData<Drilldown>(canView && query ? financeApiPaths(query) : []);

  if (!canView) return <p className="text-sm text-gray-500 p-4">You don&apos;t have access to the finance dashboard.</p>;
  if (!query) return (
    <div className="space-y-4">
      <DrillHeader backHref="/finance" backLabel="Finance dashboard" title="Finance details" />
      <EmptyState message="Unknown view. Go back to the finance dashboard and choose a figure." />
    </div>
  );

  // "This month" cards and chart months both come back with the month they cover.
  const month = query.month ?? data?.[0]?.month ?? undefined;
  const title = month ? `${FINANCE_VIEW_TITLE[query.view]}, ${monthLabel(month)}` : FINANCE_VIEW_TITLE[query.view];
  const countLine = (d: Drilldown) => `${d.count} ${d.count === 1 ? "record" : "records"} · total ${formatINR(d.total)}`;
  const customer = query.customerId ? data?.[0]?.rows[0]?.party : undefined;

  return (
    <div className="space-y-5 max-w-6xl" data-testid="drill-finance-page">
      <DrillHeader backHref="/finance" backLabel="Finance dashboard" title={customer ? `${title}: ${customer}` : title} summary={data && data.length === 1 ? countLine(data[0]) : undefined} />
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!error && !data && <p className="text-sm text-gray-500">Loading...</p>}
      {data?.map((d) => (
        <section key={d.view} className="space-y-2">
          {data.length > 1 && (
            <div>
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-heading)" }}>{FINANCE_VIEW_TITLE[d.view]}</h2>
              <p className="text-xs text-gray-500">{countLine(d)}</p>
            </div>
          )}
          <FinanceList rows={d.rows} perms={user?.permissions ?? []} empty={FINANCE_EMPTY[d.view]} />
        </section>
      ))}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-gray-500">Loading...</p>}>
      <FinanceDetails />
    </Suspense>
  );
}
