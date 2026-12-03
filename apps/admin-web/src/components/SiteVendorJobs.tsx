"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";
import { VendorJobTimeline } from "@/components/VendorJobTimeline";
import { formatDueDate } from "@/lib/vendorJobs";

interface Job {
  id: string;
  workOrderNumber: string;
  title: string;
  status: string;
  dueDate: string | null;
  vendor: { id: string; name: string } | null;
}

/** Vendor jobs of one site, with their internal timeline and photos. Work-order managers only. */
export function SiteVendorJobs({ siteId }: { siteId: string }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_work_orders");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    if (!canManage) return;
    api<Job[]>(`/work-orders?siteId=${encodeURIComponent(siteId)}`).then((all) => setJobs(all.filter((j) => j.vendor))).catch(() => setJobs([]));
  }, [siteId, canManage]);

  if (!canManage || jobs.length === 0) return null;
  return (
    <div className="card p-4" data-testid="site-vendor-jobs">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Vendor jobs</h2>
        <Link href="/work-orders" className="text-xs underline">Work orders</Link>
      </div>
      <ul className="divide-y divide-gray-100">
        {jobs.map((j) => (
          <li key={j.id} className="py-2">
            <button type="button" className="w-full text-left" onClick={() => setOpenId(openId === j.id ? null : j.id)}>
              <p className="text-sm font-medium">{j.title}</p>
              <p className="text-xs text-gray-500">
                {j.workOrderNumber} · {j.vendor!.name} · {j.status.replaceAll("_", " ")}
                {j.dueDate ? ` · due ${formatDueDate(j.dueDate)}` : ""}
              </p>
            </button>
            {openId === j.id && <div className="mt-2"><p className="text-[11px] text-gray-400">Vendor updates (internal: customers do not see these)</p><VendorJobTimeline workOrderId={j.id} /></div>}
          </li>
        ))}
      </ul>
    </div>
  );
}
