"use client";

import Link from "next/link";
import { useState } from "react";
import { Chip, Empty, ErrorBox, Loading, useApi } from "@/components/ui";
import { formatDate, words } from "@/lib/format";
import { isOverdue, jobTone, type Job } from "@/lib/jobs";

export default function JobsPage() {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useApi<{ jobs: Job[]; hasMore: boolean }>(`/vendor/jobs?status=${status}&page=${page}`);

  return (
    <>
      <h1 className="text-2xl">Jobs</h1>
      <div className="flex gap-2">
        {[["open", "Open"], ["completed", "Completed"], ["", "All"]].map(([value, label]) => (
          <button key={label} className={status === value ? "btn-primary" : "btn-secondary"} aria-pressed={status === value} onClick={() => { setStatus(value); setPage(1); }}>
            {label}
          </button>
        ))}
      </div>
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && !data && <Loading />}
      {data?.jobs.length === 0 && <Empty>No jobs here.</Empty>}
      <ul className="space-y-3">
        {data?.jobs.map((j) => (
          <li key={j.id}>
            <Link href={`/jobs/${j.id}`} className="card block">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold">{j.title}</p>
                <Chip tone={jobTone(j.status)}>{words(j.status)}</Chip>
              </div>
              <p className="text-sm text-slate-700">{j.site.companyName || j.site.address}{j.site.city ? `, ${j.site.city}` : ""}</p>
              <p className="font-mono text-xs text-slate-500">{j.workOrderNumber}</p>
              {j.dueDate && <p className={"text-sm " + (isOverdue(j) ? "font-semibold text-red-700" : "text-slate-600")}>{isOverdue(j) ? "Overdue: was due " : "Due "}{formatDate(j.dueDate)}</p>}
            </Link>
          </li>
        ))}
      </ul>
      <div className="flex justify-between">
        {page > 1 ? <button className="btn-secondary" onClick={() => setPage(page - 1)}>Previous</button> : <span />}
        {data?.hasMore && <button className="btn-secondary" onClick={() => setPage(page + 1)}>Next</button>}
      </div>
    </>
  );
}
