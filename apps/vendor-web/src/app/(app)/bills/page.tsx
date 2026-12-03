"use client";

import { useState } from "react";
import { Chip, Empty, ErrorBox, Loading, useApi } from "@/components/ui";
import { formatDate, inr, words } from "@/lib/format";

interface Bill {
  id: string;
  billNumber: string;
  billDate: string;
  dueDate: string | null;
  total: string;
  status: string;
  statusLabel: string;
  settled: string | null;
  outstanding: string | null;
}

interface Payment {
  id: string;
  paidDate: string;
  amount: string;
  tdsAmount: string;
  method: string;
  reference: string | null;
  billNumber: string | null;
}

const tone = (status: string) => (status === "paid" ? "good" : status === "rejected" || status === "cancelled" ? "bad" : status === "uploaded" ? "plain" : "warn");

function Bills() {
  const { data, error, reload } = useApi<{ bills: Bill[]; outstanding: { count: number; amount: string } }>("/vendor/bills");
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <p className="card">Due to you: <b className="font-display text-xl">{inr(data.outstanding.amount)}</b> on {data.outstanding.count} bill(s)</p>
      {data.bills.length === 0 && <Empty>No bills recorded yet.</Empty>}
      <ul className="space-y-3">
        {data.bills.map((b) => (
          <li key={b.id} className="card text-sm">
            <div className="flex items-start justify-between gap-2">
              <p className="font-mono font-semibold">{b.billNumber}</p>
              <Chip tone={tone(b.status)}>{b.statusLabel}</Chip>
            </div>
            <p>{formatDate(b.billDate)}{b.dueDate ? ` · due ${formatDate(b.dueDate)}` : ""}</p>
            <p>Total {inr(b.total)}</p>
            {b.settled != null && <p>Paid (incl. TDS) {inr(b.settled)}</p>}
            {b.outstanding != null && <p className="font-semibold">Balance {inr(b.outstanding)}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

function Payments() {
  const { data, error, reload } = useApi<{ payments: Payment[] }>("/vendor/payments");
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <Loading />;
  if (data.payments.length === 0) return <Empty>No payments recorded yet.</Empty>;
  return (
    <ul className="space-y-3">
      {data.payments.map((p) => (
        <li key={p.id} className="card text-sm">
          <p className="font-semibold">{inr(p.amount)} <span className="font-normal text-slate-600">on {formatDate(p.paidDate)}</span></p>
          {Number(p.tdsAmount) > 0 && <p>TDS deducted {inr(p.tdsAmount)}</p>}
          <p className="text-slate-600">{words(p.method)}{p.reference ? ` · ${p.reference}` : ""}</p>
          <p className="text-slate-600">{p.billNumber ? `For bill ${p.billNumber}` : "Advance"}</p>
        </li>
      ))}
    </ul>
  );
}

export default function BillsPage() {
  const [tab, setTab] = useState<"bills" | "payments">("bills");
  return (
    <>
      <h1 className="text-2xl">Bills and payments</h1>
      <div className="flex gap-2">
        {(["bills", "payments"] as const).map((value) => (
          <button key={value} className={tab === value ? "btn-primary" : "btn-secondary"} aria-pressed={tab === value} onClick={() => setTab(value)}>{words(value)}</button>
        ))}
      </div>
      {tab === "bills" ? <Bills /> : <Payments />}
    </>
  );
}
