"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthContext";
import { DrillHeader } from "@/components/drilldown/DrillHeader";
import { EmptyState, SiteList, type SiteItem } from "@/components/drilldown/RecordList";
import { useApiData } from "@/components/drilldown/useApiData";
import { PHASE_LABEL, parsePhase } from "@/lib/dashboardDrilldown";

function PhaseSites() {
  const phase = parsePhase(useSearchParams().get("phase"));
  const { user } = useAuth();
  const { data, error } = useApiData<SiteItem[]>(phase ? [`/dashboard/sites?phase=${phase}`] : []);
  const label = phase ? PHASE_LABEL[phase] : "";
  const sites = data?.[0];

  return (
    <div className="space-y-4" data-testid="drill-sites-page">
      <DrillHeader backHref="/dashboard" backLabel="Dashboard" title={phase ? `${label} sites` : "Sites"} summary={sites ? `${sites.length} ${sites.length === 1 ? "site" : "sites"} in this phase` : undefined} />
      {!phase && <EmptyState message="Unknown phase. Go back to the dashboard and choose a card." />}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {phase && !error && !sites && <p className="text-sm text-gray-500">Loading...</p>}
      {sites && <SiteList sites={sites} perms={user?.permissions ?? []} empty={`No sites are in the ${label} phase.`} />}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-gray-500">Loading...</p>}>
      <PhaseSites />
    </Suspense>
  );
}
