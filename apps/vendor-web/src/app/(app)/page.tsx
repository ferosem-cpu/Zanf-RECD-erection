"use client";

import Link from "next/link";
import { ErrorBox, Loading, useApi } from "@/components/ui";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import type { Job } from "@/lib/jobs";
import { countdown, type RfqListItem } from "@/lib/rfq";

interface Dashboard {
  openJobs: number;
  dueThisWeek: number;
  rfqsAwaitingQuote: number;
  quotesSubmitted: number;
  billsOutstanding: { count: number; amount: string };
}

/** "Due soon" and "RFQs closing soon": the first few of each, nearest first. */
function Soon() {
  const jobs = useApi<{ jobs: Job[] }>("/vendor/jobs?status=open").data?.jobs.filter((j) => j.dueDate).slice(0, 3) ?? [];
  const rfqs = (useApi<{ rfqs: RfqListItem[] }>("/vendor/rfqs?state=open").data?.rfqs ?? [])
    .filter((r) => !r.declined)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .slice(0, 3);
  return (
    <>
      {jobs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Due soon</h2>
          {jobs.map((j) => (
            <Link key={j.id} href={`/jobs/${j.id}`} className="card block text-sm">
              <b>{j.title}</b> · due {formatDate(j.dueDate)}
            </Link>
          ))}
        </section>
      )}
      {rfqs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">RFQs closing soon</h2>
          {rfqs.map((r) => (
            <Link key={r.id} href={`/rfqs/${r.id}`} className="card block text-sm">
              <b>{r.title}</b> · {formatDateTime(r.dueAt)} ({countdown(r.dueAt)})
            </Link>
          ))}
        </section>
      )}
    </>
  );
}

export default function HomePage() {
  const { data, error, reload } = useApi<Dashboard>("/vendor/dashboard");
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <Loading />;
  const cards: [string, string, string][] = [
    ["/jobs", String(data.openJobs), "Open jobs"],
    ["/jobs", String(data.dueThisWeek), "Due this week or overdue"],
    ["/rfqs", String(data.rfqsAwaitingQuote), "RFQs awaiting your quote"],
    ["/rfqs", String(data.quotesSubmitted), "Quotes submitted"],
    ["/bills", inr(data.billsOutstanding.amount), `Due to you (${data.billsOutstanding.count} bills)`],
  ];
  return (
    <>
      <h1 className="text-2xl">Home</h1>
      <div className="grid grid-cols-2 gap-3">
        {cards.map(([href, value, label]) => (
          <Link key={label} href={href} className="card block">
            <p className="font-display text-2xl font-bold">{value}</p>
            <p className="text-sm text-slate-600">{label}</p>
          </Link>
        ))}
      </div>
      <Soon />
    </>
  );
}
