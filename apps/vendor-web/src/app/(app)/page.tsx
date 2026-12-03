"use client";

import Link from "next/link";
import { ErrorBox, Loading, useApi } from "@/components/ui";
import { inr } from "@/lib/format";

interface Dashboard {
  openJobs: number;
  dueThisWeek: number;
  rfqsAwaitingQuote: number;
  quotesSubmitted: number;
  billsOutstanding: { count: number; amount: string };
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
    </>
  );
}
