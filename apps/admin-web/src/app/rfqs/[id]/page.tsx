"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, openFileFromApi, uploadFile } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";
import { canAward, compareQuotes, formatIst, inr, istInputToIso } from "@/lib/rfq";
import { dueDateToIso } from "@/lib/vendorJobs";

interface Revision {
  revision: number;
  amount: string;
  gstPercent: string | null;
  notes: string | null;
  createdAt: string;
}

interface Quote {
  id: string;
  vendorId: string;
  vendorName: string;
  amount: string;
  gstPercent: string | null;
  notes: string | null;
  validUntil: string | null;
  leadTimeDays: number | null;
  status: string;
  revision: number;
  submittedAt: string;
  revisions: Revision[];
}

interface RfqFile {
  id: string;
  fileName: string;
  vendorId: string | null;
  quoteId: string | null;
}

interface Rfq {
  id: string;
  rfqNumber: string;
  title: string;
  scope: string;
  status: string;
  dueAt: string;
  cancelReason: string | null;
  awardedQuoteId: string | null;
  sites: { id: string; companyName: string | null; address: string | null }[];
  invites: { vendorId: string; vendorName: string; firstViewedAt: string | null; declinedAt: string | null; declineReason: string | null }[];
  quotes: Quote[];
  files: RfqFile[];
  jobs: { id: string; workOrderNumber: string; status: string }[];
}

const siteLabel = (s: { companyName: string | null; address: string | null; id: string }) => s.companyName || s.address || s.id;
const button = "rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium hover:bg-gray-50 disabled:opacity-50";

export default function RfqDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const [rfq, setRfq] = useState<Rfq | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newDue, setNewDue] = useState("");
  const [award, setAward] = useState<Quote | null>(null);
  const [job, setJob] = useState({ create: false, siteId: "", title: "", dueDate: "" });

  const load = useCallback(() => {
    api<Rfq>(`/rfqs/${id}`).then(setRfq).catch((e) => setError(e instanceof Error ? e.message : "Failed to load the RFQ"));
  }, [id]);
  useEffect(load, [load]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const post = (path: string, body?: unknown) => run(() => api(`/rfqs/${id}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }));

  if (!rfq) return <p className="text-sm text-gray-500">{error ?? "Loading…"}</p>;

  const finished = rfq.status === "awarded" || rfq.status === "cancelled";
  const rows = compareQuotes(rfq.quotes);

  function openAward(q: Quote) {
    setAward(q);
    setJob({ create: false, siteId: rfq!.sites[0]?.id ?? "", title: rfq!.title, dueDate: "" });
  }

  async function confirmAward(e: React.FormEvent) {
    e.preventDefault();
    const createJob = job.create ? { siteId: job.siteId, title: job.title, dueDate: dueDateToIso(job.dueDate) ?? undefined } : undefined;
    await post("/award", { quoteId: award!.id, createJob });
    setAward(null);
  }

  return (
    <div className="space-y-5 max-w-5xl" data-testid="rfq-detail">
      <div>
        <Link href="/rfqs" className="text-xs text-gray-500 underline">All RFQs</Link>
        <h1 className="text-xl font-semibold" style={{ color: "var(--text-heading)" }}>{rfq.title}</h1>
        <p className="text-sm text-gray-500">
          <span className="font-mono">{rfq.rfqNumber}</span> · {rfq.status} · quote by {formatIst(rfq.dueAt)}
          {rfq.cancelReason ? ` · ${rfq.cancelReason}` : ""}
        </p>
      </div>

      {error && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</p>}

      <div className="card p-4 space-y-3">
        <p className="text-sm whitespace-pre-line">{rfq.scope}</p>
        {rfq.sites.length > 0 && (
          <p className="text-xs text-gray-500">
            Sites: {rfq.sites.map((s, i) => (
              <span key={s.id}>{i > 0 ? ", " : ""}<Link className="underline" href={`/sites/${s.id}`}>{siteLabel(s)}</Link></span>
            ))}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {rfq.status === "draft" && <button className="btn-primary px-3 py-1.5 text-xs" disabled={busy} onClick={() => post("/send")}>Send to vendors</button>}
          {rfq.status === "sent" && <button className={button} disabled={busy} onClick={() => confirm("Close the RFQ to further quotes?") && post("/close")}>Close now</button>}
          {!finished && (
            <button className={button} disabled={busy} onClick={() => confirm("Cancel this RFQ?") && post("/cancel")}>Cancel RFQ</button>
          )}
          {(rfq.status === "sent" || rfq.status === "closed") && (
            <>
              <input type="datetime-local" aria-label="New deadline (India time)" className="field text-xs" value={newDue} onChange={(e) => setNewDue(e.target.value)} />
              <button className={button} disabled={busy || !newDue} onClick={() => post("/extend", { dueAt: istInputToIso(newDue) })}>Extend deadline</button>
            </>
          )}
        </div>
      </div>

      <div className="card p-4">
        <p className="text-sm font-semibold mb-2">RFQ documents (invited vendors can open these)</p>
        <ul className="space-y-1 mb-2">
          {rfq.files.filter((f) => !f.vendorId).map((f) => (
            <li key={f.id}><button className="text-xs underline" onClick={() => openFileFromApi(`/rfqs/files/${f.id}/content`)}>{f.fileName}</button></li>
          ))}
        </ul>
        {!finished && (
          <input
            type="file"
            accept="image/*,application/pdf"
            className="text-xs"
            disabled={busy}
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) void run(() => uploadFile(`/rfqs/${id}/files?fileName=${encodeURIComponent(picked.name)}`, picked));
            }}
          />
        )}
        <p className="mt-1 text-[11px] text-gray-400">Photos or PDF, up to 4 MB each.</p>
      </div>

      <div className="card p-4">
        <p className="text-sm font-semibold mb-2">Invited vendors</p>
        <ul className="text-xs text-gray-600 space-y-1">
          {rfq.invites.map((i) => (
            <li key={i.vendorId}>
              <span className="font-medium">{i.vendorName}</span>{" "}
              {i.declinedAt ? `declined${i.declineReason ? `: ${i.declineReason}` : ""}` : i.firstViewedAt ? `viewed ${formatIst(i.firstViewedAt)}` : "not viewed yet"}
            </li>
          ))}
          {rfq.invites.length === 0 && <li>No vendors invited.</li>}
        </ul>
      </div>

      <div className="card p-4 overflow-x-auto">
        <p className="text-sm font-semibold mb-2">Compare quotes</p>
        {rows.length === 0 ? (
          <p className="text-sm text-gray-400">No quotes yet.</p>
        ) : (
          <table className="w-full text-xs" data-testid="rfq-compare">
            <thead>
              <tr className="text-left text-gray-500">
                {["Vendor", "Amount", "GST %", "Total", "Lead time", "Valid till", "Revision", "Submitted", ""].map((h) => <th key={h} className="py-1 pr-3">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ quote: q, total, lowest }) => (
                <tr key={q.id} className={`border-t border-gray-100 align-top ${lowest ? "bg-green-50" : ""}`}>
                  <td className="py-2 pr-3">
                    <p className="font-medium">{q.vendorName}</p>
                    <p className="text-gray-500">{q.status.replaceAll("_", " ")}{lowest ? " · lowest" : ""}</p>
                    {q.notes && <p className="text-gray-500 whitespace-pre-line">{q.notes}</p>}
                    {rfq.files.filter((f) => f.quoteId === q.id).map((f) => (
                      <button key={f.id} className="block underline" onClick={() => openFileFromApi(`/rfqs/files/${f.id}/content`)}>{f.fileName}</button>
                    ))}
                  </td>
                  <td className="py-2 pr-3">{inr(q.amount)}</td>
                  <td className="py-2 pr-3">{q.gstPercent == null ? "-" : Number(q.gstPercent)}</td>
                  <td className="py-2 pr-3 font-semibold">{inr(total)}</td>
                  <td className="py-2 pr-3">{q.leadTimeDays == null ? "-" : `${q.leadTimeDays} days`}</td>
                  <td className="py-2 pr-3">{q.validUntil ? new Date(q.validUntil).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : "-"}</td>
                  <td className="py-2 pr-3">
                    {q.revision > 1 ? (
                      <details>
                        <summary className="cursor-pointer">{q.revision}</summary>
                        {q.revisions.map((r) => <p key={r.revision}>#{r.revision}: {inr(r.amount)} · {formatIst(r.createdAt)}</p>)}
                      </details>
                    ) : q.revision}
                  </td>
                  <td className="py-2 pr-3">{formatIst(q.submittedAt)}</td>
                  <td className="py-2">
                    {q.status === "submitted" && canAward(rfq) && <button className={button} disabled={busy} onClick={() => openAward(q)}>Award</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rfq.status === "sent" && !canAward(rfq) && <p className="mt-2 text-xs text-gray-400">Award is possible after the deadline, or after closing the RFQ.</p>}
      </div>

      {rfq.jobs.length > 0 && (
        <p className="text-sm">
          Job created: {rfq.jobs.map((j) => <Link key={j.id} href="/work-orders" className="underline mr-2">{j.workOrderNumber} ({j.status})</Link>)}
        </p>
      )}

      {award && (
        <div className="modal-backdrop" onClick={() => setAward(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-2">Award to {award.vendorName}</h3>
            <p className="text-sm text-gray-600 mb-3">Every invited vendor is told only whether they were awarded. No names or amounts are shared.</p>
            <form onSubmit={confirmAward} className="space-y-3">
              {rfq.sites.length > 0 && hasPermission("manage_work_orders") && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={job.create} onChange={(e) => setJob({ ...job, create: e.target.checked })} />
                  Also create a job for this vendor
                </label>
              )}
              {job.create && (
                <>
                  <select required className="field w-full" value={job.siteId} onChange={(e) => setJob({ ...job, siteId: e.target.value })}>
                    {rfq.sites.map((s) => <option key={s.id} value={s.id}>{siteLabel(s)}</option>)}
                  </select>
                  <input required className="field w-full" placeholder="Job title" value={job.title} onChange={(e) => setJob({ ...job, title: e.target.value })} />
                  <input type="date" aria-label="Job due date" className="field w-full" value={job.dueDate} onChange={(e) => setJob({ ...job, dueDate: e.target.value })} />
                </>
              )}
              <div className="flex justify-end gap-3">
                <button type="button" className={button} onClick={() => setAward(null)}>Cancel</button>
                <button type="submit" disabled={busy} className="btn-primary px-4 py-2 text-sm">Award</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
