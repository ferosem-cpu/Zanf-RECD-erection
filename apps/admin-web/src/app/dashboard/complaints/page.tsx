"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthContext";
import { DrillHeader } from "@/components/drilldown/DrillHeader";
import { ComplaintList, EmptyState, type ComplaintItem } from "@/components/drilldown/RecordList";
import { useApiData } from "@/components/drilldown/useApiData";
import { parseComplaintStatus, pretty } from "@/lib/dashboardDrilldown";

function StatusComplaints() {
  const status = parseComplaintStatus(useSearchParams().get("status"));
  const { user } = useAuth();
  const { data, error } = useApiData<ComplaintItem[]>(status ? [`/dashboard/complaints?status=${status}`] : []);
  const complaints = data?.[0];

  return (
    <div className="space-y-4" data-testid="drill-complaints-page">
      <DrillHeader backHref="/dashboard" backLabel="Dashboard" title={status ? `${pretty(status)} complaints` : "Complaints"} summary={complaints ? `${complaints.length} ${complaints.length === 1 ? "complaint" : "complaints"}` : undefined} />
      {!status && <EmptyState message="Unknown status. Go back to the dashboard and choose a status." />}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {status && !error && !complaints && <p className="text-sm text-gray-500">Loading...</p>}
      {complaints && <ComplaintList complaints={complaints} perms={user?.permissions ?? []} empty={`No ${pretty(status!).toLowerCase()} complaints.`} />}
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="text-sm text-gray-500">Loading...</p>}>
      <StatusComplaints />
    </Suspense>
  );
}
