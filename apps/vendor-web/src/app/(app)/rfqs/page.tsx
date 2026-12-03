"use client";

import Link from "next/link";
import { useState } from "react";
import { Chip, Empty, ErrorBox, Loading, useApi } from "@/components/ui";
import { formatDateTime, inr } from "@/lib/format";
import { countdown, stateLabel, type RfqListItem } from "@/lib/rfq";

export default function RfqsPage() {
  const [state, setState] = useState("open");
  const { data, error, loading, reload } = useApi<{ rfqs: RfqListItem[] }>(`/vendor/rfqs?state=${state}`);
  return (
    <>
      <h1 className="text-2xl">Requests for quote</h1>
      <div className="flex gap-2">
        {[["open", "Open"], ["closed", "Closed"]].map(([value, label]) => (
          <button key={value} className={state === value ? "btn-primary" : "btn-secondary"} aria-pressed={state === value} onClick={() => setState(value)}>{label}</button>
        ))}
      </div>
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && !data && <Loading />}
      {data?.rfqs.length === 0 && <Empty>No requests here.</Empty>}
      <ul className="space-y-3">
        {data?.rfqs.map((r) => {
          const s = stateLabel(r);
          return (
            <li key={r.id}>
              <Link href={`/rfqs/${r.id}`} className="card block">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-semibold">{r.title}</p>
                  <Chip tone={s.tone}>{s.text}</Chip>
                </div>
                <p className="font-mono text-xs text-slate-500">{r.rfqNumber}</p>
                <p className="text-sm">Quote by {formatDateTime(r.dueAt)}{r.open ? ` · ${countdown(r.dueAt)}` : ""}</p>
                {r.mine && <p className="text-sm text-slate-600">Your quote: {inr(r.mine.amount)} + GST (revision {r.mine.revision})</p>}
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}
