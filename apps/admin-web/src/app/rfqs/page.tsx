"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { DataTable } from "@/components/DataTable";
import { formatIst, istInputToIso } from "@/lib/rfq";

interface RfqRow {
  id: string;
  rfqNumber: string;
  title: string;
  status: string;
  dueAt: string;
  invitedCount: number;
  quoteCount: number;
}

interface SiteOption {
  id: string;
  companyName: string | null;
  address: string | null;
}

const emptyForm = { title: "", scope: "", dueAt: "", siteIds: [] as string[], vendorIds: [] as string[] };

function Picker({ label, options, selected, onChange }: { label: string; options: { id: string; label: string }[]; selected: string[]; onChange: (ids: string[]) => void }) {
  return (
    <div>
      <p className="block text-xs font-medium text-gray-500 mb-1">{label}</p>
      <div className="max-h-36 overflow-y-auto rounded-lg border border-gray-200 p-2 space-y-1">
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(o.id)}
              onChange={(e) => onChange(e.target.checked ? [...selected, o.id] : selected.filter((id) => id !== o.id))}
            />
            <span>{o.label}</span>
          </label>
        ))}
        {options.length === 0 && <p className="text-xs text-gray-400">Nothing to choose from.</p>}
      </div>
    </div>
  );
}

export default function RfqsPage() {
  const [rfqs, setRfqs] = useState<RfqRow[]>([]);
  const [vendors, setVendors] = useState<{ id: string; name: string }[]>([]);
  const [sites, setSites] = useState<SiteOption[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  function load() {
    api<RfqRow[]>("/rfqs").then(setRfqs).catch((e) => setError(e instanceof Error ? e.message : "Failed to load RFQs"));
    api<{ id: string; name: string }[]>("/rfqs/vendors").then(setVendors).catch(() => {});
    api<SiteOption[]>("/sites").then(setSites).catch(() => {});
  }
  useEffect(load, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const created = await api<{ id: string }>("/rfqs", {
        method: "POST",
        body: JSON.stringify({ ...form, dueAt: istInputToIso(form.dueAt) }),
      });
      window.location.href = `/rfqs/${created.id}`;
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to create the RFQ");
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl" data-testid="rfqs-page">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>RFQs</h1>
          <p className="mt-1 text-sm text-gray-500">Ask approved vendors for quotes, compare them and award. Quotes are not payables.</p>
        </div>
        <button onClick={() => { setForm(emptyForm); setFormError(null); setOpen(true); }} className="btn-primary px-4 py-2 text-sm self-start">+ New RFQ</button>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <DataTable
        storageKey="rfqs"
        title="RFQs"
        rows={rfqs}
        rowKey={(r) => r.id}
        emptyMessage="No RFQs yet."
        columns={[
          { key: "number", label: "RFQ #", alwaysVisible: true, filterType: "text", accessor: (r) => r.rfqNumber, render: (r) => <Link className="font-mono text-xs font-semibold underline" href={`/rfqs/${r.id}`}>{r.rfqNumber}</Link> },
          { key: "title", label: "Title", filterType: "text", accessor: (r) => r.title },
          { key: "status", label: "Status", accessor: (r) => r.status },
          { key: "due", label: "Quote by", accessor: (r) => formatIst(r.dueAt) },
          { key: "invited", label: "Invited", accessor: (r) => r.invitedCount },
          { key: "quotes", label: "Quotes", accessor: (r) => r.quoteCount },
        ]}
      >
        {(filtered) => (
          <div className="cards-mobile">
            {filtered.map((r) => (
              <Link key={r.id} href={`/rfqs/${r.id}`} className="data-card block">
                <p className="font-mono text-xs font-semibold">{r.rfqNumber} · {r.status}</p>
                <p className="text-sm font-semibold truncate">{r.title}</p>
                <p className="text-xs text-gray-500">Quote by {formatIst(r.dueAt)} · {r.quoteCount}/{r.invitedCount} quotes</p>
              </Link>
            ))}
            {filtered.length === 0 && <div className="card p-6 text-center text-sm text-gray-400">No RFQs.</div>}
          </div>
        )}
      </DataTable>

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold">New RFQ</h3>
              <button onClick={() => setOpen(false)} className="text-gray-400">✕</button>
            </div>
            <form onSubmit={submit} className="space-y-3">
              <input required maxLength={200} placeholder="Title" className="field w-full" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              <textarea required rows={4} placeholder="Scope of work / supply (vendors read this)" className="field w-full" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} />
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Quote deadline (India time)</label>
                <input required type="datetime-local" className="field w-full" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />
              </div>
              <Picker label="Sites (optional)" selected={form.siteIds} onChange={(siteIds) => setForm({ ...form, siteIds })} options={sites.map((s) => ({ id: s.id, label: s.companyName || s.address || s.id }))} />
              <Picker label="Invite vendors" selected={form.vendorIds} onChange={(vendorIds) => setForm({ ...form, vendorIds })} options={vendors.map((v) => ({ id: v.id, label: v.name }))} />
              <p className="text-xs text-gray-400">The RFQ is saved as a draft. Add documents on the next screen, then send it.</p>
              {formError && <p className="text-sm text-red-600">{formError}</p>}
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm">Cancel</button>
                <button type="submit" disabled={saving} className="btn-primary px-4 py-2 text-sm">{saving ? "Saving…" : "Save draft"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
