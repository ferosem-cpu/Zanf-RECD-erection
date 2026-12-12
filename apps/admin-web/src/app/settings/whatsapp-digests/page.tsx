"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";

interface DraftRecipient { userId: string; name: string; scope: string; phone: string; text: string }
interface Draft {
  id: string; customerName: string; day: string; code: string;
  status: "pending" | "approved" | "skipped" | "expired"; expiresAt: string;
  decidedAt: string | null; decidedVia: "whatsapp" | "tracker" | null; recipients: DraftRecipient[];
}

const STATUS_LABEL: Record<Draft["status"], string> = { pending: "Waiting for you", approved: "Sent", skipped: "Skipped", expired: "Expired, not sent" };
const fmtDay = (d: string) => new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const fmtTime = (t: string) => new Date(t).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

/** Super Admin only: each day's customer WhatsApp summary waits here (and on WhatsApp) for approval.
 * Nothing reaches the customer until Approve, or YES <code> from the approver's WhatsApp. */
export default function WhatsappDigestsPage() {
  const { user, hasPermission } = useAuth();
  const canManage = user?.role.key === "super_admin" && hasPermission("manage_settings");
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDrafts((await api<{ drafts: Draft[] }>("/whatsapp/digests/drafts")).drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  useEffect(() => { if (canManage) load(); }, [canManage, load]);

  if (!canManage) return <p className="p-6 text-sm text-gray-500">Only the Super Admin can approve customer WhatsApp summaries.</p>;

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const changed = (d: Draft) => Object.entries(edits[d.id] ?? {}).filter(([uid, t]) => d.recipients.find((r) => r.userId === uid)?.text !== t);
  const save = async (d: Draft) => {
    const list = changed(d).map(([userId, text]) => ({ userId, text }));
    if (list.length) await api(`/whatsapp/digests/drafts/${d.id}`, { method: "PATCH", body: JSON.stringify({ recipients: list }) });
  };

  function approve(d: Draft) {
    if (!confirm(`Send today's update to ${d.recipients.length} ${d.recipients.length === 1 ? "person" : "people"} at ${d.customerName} on WhatsApp?`)) return;
    run(d.id, async () => {
      await save(d);
      const r = await api<{ queued: number }>(`/whatsapp/digests/drafts/${d.id}/approve`, { method: "POST" });
      setEdits((e) => ({ ...e, [d.id]: {} }));
      return `Sending to ${r.queued} ${r.queued === 1 ? "person" : "people"} at ${d.customerName}.`;
    });
  }

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div>
        <Link href="/settings" className="text-sm text-gray-500">← Settings</Link>
        <h1 className="text-lg sm:text-xl font-semibold mt-1">Customer WhatsApp summaries</h1>
        <p className="text-sm text-gray-500">
          Each day&apos;s site updates for a customer wait here for you. You can edit any message, then Approve to send it or
          Skip to send nothing. Replying YES or SKIP with the code on WhatsApp does the same. Anything not approved by
          8 PM is not sent.
        </p>
      </div>

      {error && <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{error}</p>}
      {notice && <p className="text-sm text-green-700 bg-green-50 border border-green-100 rounded-lg px-3 py-2">{notice}</p>}

      {drafts === null ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : drafts.length === 0 ? (
        <p className="text-sm text-gray-400">No summaries in the last 7 days.</p>
      ) : (
        drafts.map((d) => (
          <section key={d.id} className="card p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h2 className="text-base font-semibold">{d.customerName}</h2>
                <p className="text-xs text-gray-500">
                  {fmtDay(d.day)} · code {d.code}
                  {d.status === "pending" && ` · send by ${fmtTime(d.expiresAt)}`}
                  {d.decidedAt && ` · ${d.status === "approved" ? "approved" : "skipped"} ${d.decidedVia === "whatsapp" ? "on WhatsApp" : "here"} at ${fmtTime(d.decidedAt)}`}
                </p>
              </div>
              <span className={`badge ${d.status === "pending" ? "badge-accent" : ""}`}>{STATUS_LABEL[d.status]}</span>
            </div>

            <div className="space-y-4">
              {d.recipients.map((r) => (
                <div key={r.userId}>
                  <p className="text-sm font-medium">
                    {r.name} <span className="text-gray-500 font-normal">({r.scope}) · {r.phone}</span>
                  </p>
                  {d.status === "pending" ? (
                    <textarea
                      className="input w-full mt-1 font-mono text-xs"
                      rows={Math.min(14, r.text.split("\n").length + 1)}
                      maxLength={1500}
                      value={edits[d.id]?.[r.userId] ?? r.text}
                      onChange={(e) => setEdits((all) => ({ ...all, [d.id]: { ...(all[d.id] ?? {}), [r.userId]: e.target.value } }))}
                    />
                  ) : (
                    <pre className="mt-1 whitespace-pre-wrap text-xs text-gray-600 bg-gray-50 rounded-lg p-2">{r.text}</pre>
                  )}
                </div>
              ))}
            </div>

            {d.status === "pending" && (
              <div className="flex flex-wrap gap-2 mt-4">
                <button className="btn-primary px-4 py-2 text-sm" disabled={busy === d.id} onClick={() => approve(d)}>
                  Approve and send
                </button>
                {changed(d).length > 0 && (
                  <button className="px-4 py-2 text-sm border rounded-lg" disabled={busy === d.id} onClick={() => run(d.id, async () => { await save(d); setEdits((e) => ({ ...e, [d.id]: {} })); return "Changes saved. Nothing has been sent yet."; })}>
                    Save changes
                  </button>
                )}
                <button className="px-4 py-2 text-sm border rounded-lg" disabled={busy === d.id} onClick={() => run(d.id, async () => { await api(`/whatsapp/digests/drafts/${d.id}/skip`, { method: "POST" }); return `Skipped. Nothing will be sent to ${d.customerName} today.`; })}>
                  Skip today
                </button>
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}
