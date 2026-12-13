"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";
import { invoiceStatusDisplay, type SettledVia } from "@/lib/invoiceDisplay";
import { formatINR, formatDate, INVOICE_STATUS_LABEL, statusPillClass } from "@/lib/finance";
import { DataTable } from "@/components/DataTable";

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  docType: string;
  status: string;
  issueDate: string;
  dueDate?: string | null;
  subtotal: string;
  cgstAmount: string;
  sgstAmount: string;
  igstAmount: string;
  total: string;
  amountPaid: string;
  balance: string;
  overdue: boolean;
  settledVia?: SettledVia | null;
  customer: { id: string; name: string };
}

interface Customer {
  id: string;
  name: string;
  state?: string | null;
}

interface Product {
  id: string;
  name: string;
  model: string;
}

const today = () => new Date().toISOString().slice(0, 10);

export default function InvoicesPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_invoices");

  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [docType, setDocType] = useState("");
  const [status, setStatus] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState({
    docType: "proforma",
    customerId: "",
    placeOfSupply: "",
    issueDate: today(),
    dueDate: "",
    notes: "",
    terms: "",
  });
  const [lines, setLines] = useState([
    { productId: "", description: "", hsnCode: "", quantity: "1", unitPrice: "", discountPct: "0", taxRatePct: "18" },
  ]);
  // This customer's negotiated product prices (productId -> price), fetched whenever
  // form.customerId changes - used to auto-fill an empty unitPrice when a product is picked,
  // same "only fill if still empty" guard as the description auto-fill below.
  const [customerProductPrices, setCustomerProductPrices] = useState<Record<string, string>>({});

  function load() {
    const qs = new URLSearchParams();
    if (docType) qs.set("docType", docType);
    if (status) qs.set("status", status);
    qs.set("archived", showArchived ? "1" : "0");
    const q = qs.toString();
    api<InvoiceRow[]>(`/invoices${q ? "?" + q : ""}`).then(setRows).catch((e) => setError(e instanceof Error ? e.message : "Failed"));
    if (canManage) {
      api<Product[]>("/meta/products").then(setProducts).catch(() => {});
      api<Customer[]>("/customers").then(setCustomers).catch(() => {});
    }
  }
  useEffect(load, [docType, status, canManage, showArchived]);

  useEffect(() => {
    if (!form.customerId) {
      setCustomerProductPrices({});
      return;
    }
    api<{ products: { productId: string; price: string }[] }>(`/customer-pricing?customerId=${form.customerId}`)
      .then((data) => setCustomerProductPrices(Object.fromEntries(data.products.map((p) => [p.productId, p.price]))))
      .catch(() => setCustomerProductPrices({}));
  }, [form.customerId]);

  function addLine() {
    setLines((l) => [...l, { productId: "", description: "", hsnCode: "", quantity: "1", unitPrice: "", discountPct: "0", taxRatePct: "18" }]);
  }
  function updateLine(i: number, patch: Partial<(typeof lines)[number]>) {
    setLines((l) => l.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  }
  function removeLine(i: number) {
    setLines((l) => l.filter((_, idx) => idx !== i));
  }

  // Per-line and cumulative "below standard pricing" warnings, checked against this
  // customer's CustomerProductPrice overrides - advisory only (see cumulativeBelowStandard's
  // use below), never blocks submission, since pricing below standard is sometimes a
  // deliberate business call.
  const customerName = customers.find((c) => c.id === form.customerId)?.name ?? "this customer";
  const linePriceChecks = lines.map((l, i) => {
    const std = l.productId ? customerProductPrices[l.productId] : undefined;
    if (!std) return null;
    const unit = parseFloat(l.unitPrice) || 0;
    if (unit <= 0) return null;
    const qty = parseFloat(l.quantity) || 0;
    const discount = parseFloat(l.discountPct) || 0;
    const effectiveUnit = unit * (1 - discount / 100);
    const stdPrice = parseFloat(std);
    return { i, qty, effectiveUnit, stdPrice, belowStandard: effectiveUnit < stdPrice };
  });
  const cumulative = linePriceChecks.reduce(
    (acc, w) => (w ? { standard: acc.standard + w.stdPrice * w.qty, actual: acc.actual + w.effectiveUnit * w.qty } : acc),
    { standard: 0, actual: 0 },
  );
  const cumulativeBelowStandard = linePriceChecks.some(Boolean) && cumulative.actual < cumulative.standard;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (!form.customerId) throw new Error("Please choose a customer");
      const payload = {
        docType: form.docType,
        customerId: form.customerId,
        placeOfSupply: form.placeOfSupply || undefined,
        issueDate: new Date(form.issueDate).toISOString(),
        dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
        notes: form.notes || undefined,
        terms: form.terms || undefined,
        lineItems: lines.map((l) => ({
          productId: l.productId || undefined,
          description: l.description,
          hsnCode: l.hsnCode || undefined,
          quantity: parseFloat(l.quantity) || 0,
          unitPrice: parseFloat(l.unitPrice) || 0,
          discountPct: parseFloat(l.discountPct) || 0,
          taxRatePct: parseFloat(l.taxRatePct) || 18,
        })),
      };
      await api("/invoices", { method: "POST", body: JSON.stringify(payload) });
      setOpen(false);
      setLines([{ productId: "", description: "", hsnCode: "", quantity: "1", unitPrice: "", discountPct: "0", taxRatePct: "18" }]);
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to create invoice");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-6xl" data-testid="invoices-page">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>
            {showArchived ? "Archived invoices" : "Invoices"}
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            {showArchived
              ? "Cancelled invoices, fully paid tax invoices, and proformas whose tax invoice is fully paid."
              : "Proforma and tax invoices with payment status."}
          </p>
        </div>
        {canManage && (
          <button data-testid="invoices-new-button" onClick={() => setOpen(true)} className="btn-primary px-4 py-2 text-sm self-start sm:self-auto">
            + New invoice
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2 print:hidden">
        <div className="inline-flex rounded-lg border border-gray-300 p-0.5 text-sm" role="group" data-testid="invoices-archive-toggle">
          <button type="button" onClick={() => setShowArchived(false)} aria-pressed={!showArchived}
            className={`rounded-md px-3 py-1.5 ${!showArchived ? "bg-gray-900 text-white" : "text-gray-700"}`}>Active</button>
          <button type="button" onClick={() => setShowArchived(true)} aria-pressed={showArchived}
            className={`rounded-md px-3 py-1.5 ${showArchived ? "bg-gray-900 text-white" : "text-gray-700"}`}>Archived</button>
        </div>
        <select className="field w-auto" value={docType} onChange={(e) => setDocType(e.target.value)}>
          <option value="">All types</option>
          <option value="proforma">Proforma</option>
          <option value="tax_invoice">Tax invoice</option>
        </select>
        <select className="field w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="draft">Draft</option>
          <option value="issued">Issued</option>
          <option value="partially_paid">Partially paid</option>
          <option value="paid">Paid</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}

      <DataTable
        storageKey="invoices"
        title="Invoices"
        rows={rows}
        rowKey={(r) => r.id}
        emptyMessage="No invoices yet."
        columns={[
          {
            key: "invoiceNumber",
            label: "Invoice #",
            accessor: (r) => r.invoiceNumber,
            filterType: "text",
            alwaysVisible: true,
            render: (r) => <Link href={`/invoices/${r.id}`} className="font-mono text-xs font-semibold text-[var(--theme-accent)] hover:underline">{r.invoiceNumber}</Link>,
          },
          { key: "type", label: "Type", accessor: (r) => (r.docType === "tax_invoice" ? "Tax" : "Proforma") },
          { key: "customer", label: "Customer", accessor: (r) => r.customer.name },
          { key: "issueDate", label: "Issue date", accessor: (r) => formatDate(r.issueDate), filterType: "text" },
          { key: "amount", label: "Invoice amount", accessor: (r) => r.subtotal, filterType: "text", render: (r) => formatINR(r.subtotal) },
          {
            key: "gst",
            label: "GST",
            accessor: (r) => parseFloat(r.cgstAmount) + parseFloat(r.sgstAmount) + parseFloat(r.igstAmount),
            filterType: "text",
            render: (r) => formatINR(String(parseFloat(r.cgstAmount) + parseFloat(r.sgstAmount) + parseFloat(r.igstAmount))),
          },
          { key: "total", label: "Total", accessor: (r) => r.total, filterType: "text", render: (r) => <span className="font-semibold">{formatINR(r.total)}</span> },
          { key: "balance", label: "Balance", accessor: (r) => r.balance, filterType: "text", render: (r) => formatINR(r.balance) },
          {
            key: "status",
            label: "Status",
            accessor: (r) => invoiceStatusDisplay(r).label,
            render: (r) => (
              <>
                <span className={statusPillClass(invoiceStatusDisplay(r).pill)}>{invoiceStatusDisplay(r).label}</span>
                {r.overdue && <span className="ml-2 text-xs text-red-600 font-medium">Overdue</span>}
              </>
            ),
          },
        ]}
      >
        {(filteredRows) => (
          <div className="cards-mobile">
            {filteredRows.length === 0 ? (
              <div className="card p-6 text-center text-sm text-gray-400">
                {rows.length === 0 ? "No invoices yet." : "No rows match the current filters."}
              </div>
            ) : (
              filteredRows.map((r) => (
                <Link key={r.id} href={`/invoices/${r.id}`} className="data-card block">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <span className="font-mono text-xs font-semibold text-gray-900">{r.invoiceNumber}</span>
                    <span className={statusPillClass(invoiceStatusDisplay(r).pill)}>{invoiceStatusDisplay(r).label}</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-900 truncate">{r.customer.name}</p>
                  <div className="data-card-row"><span className="label">Amount</span><span className="value">{formatINR(r.subtotal)}</span></div>
                  <div className="data-card-row"><span className="label">GST</span><span className="value">{formatINR(String(parseFloat(r.cgstAmount) + parseFloat(r.sgstAmount) + parseFloat(r.igstAmount)))}</span></div>
                  <div className="data-card-row"><span className="label">Total</span><span className="value">{formatINR(r.total)}</span></div>
                  <div className="data-card-row"><span className="label">Balance</span><span className="value font-semibold">{formatINR(r.balance)}</span></div>
                </Link>
              ))
            )}
          </div>
        )}
      </DataTable>

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold">New invoice</h3>
              <button onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Type</label>
                  <select className="field w-full" value={form.docType} onChange={(e) => setForm({ ...form, docType: e.target.value })}>
                    <option value="proforma">Proforma</option>
                    <option value="tax_invoice">Tax invoice</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Customer</label>
                  <select required className="field w-full" value={form.customerId} onChange={(e) => {
                    const cid = e.target.value;
                    const c = customers.find((x) => x.id === cid);
                    setForm({ ...form, customerId: cid, placeOfSupply: c?.state ?? form.placeOfSupply });
                  }}>
                    <option value="">Select a customer</option>
                    {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Place of supply (state)</label>
                  <input className="field w-full" value={form.placeOfSupply} onChange={(e) => setForm({ ...form, placeOfSupply: e.target.value })} placeholder="e.g. Tamil Nadu" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Issue date</label>
                  <input type="date" required className="field w-full" value={form.issueDate} onChange={(e) => setForm({ ...form, issueDate: e.target.value })} />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Due date</label>
                  <input type="date" className="field w-full" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold uppercase tracking-wide text-gray-500">Line items</label>
                  <button type="button" onClick={addLine} className="text-xs font-medium text-[var(--theme-accent)]">+ Add line</button>
                </div>
                <div className="space-y-2">
                  {lines.map((l, i) => (
                    <div key={i} className="rounded-lg border border-gray-200 p-3 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <select
                          className="field"
                          value={l.productId}
                          onChange={(e) => {
                            const pid = e.target.value;
                            const p = products.find((x) => x.id === pid);
                            updateLine(i, {
                              productId: pid,
                              description: p && !l.description ? `${p.name} (${p.model})` : l.description,
                              unitPrice: p && customerProductPrices[pid] && !l.unitPrice ? customerProductPrices[pid] : l.unitPrice,
                            });
                          }}
                        >
                          <option value="">No product (free text line)</option>
                          {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.model})</option>)}
                        </select>
                        <input className="field" placeholder="Description" value={l.description} onChange={(e) => updateLine(i, { description: e.target.value })} required />
                        <input className="field" placeholder="SAC/HSN" value={l.hsnCode} onChange={(e) => updateLine(i, { hsnCode: e.target.value })} required />
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <input type="number" step="0.01" className="field" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} />
                        <input type="number" step="0.01" className="field" placeholder="Unit price" value={l.unitPrice} onChange={(e) => updateLine(i, { unitPrice: e.target.value })} />
                        <input type="number" step="0.01" className="field" placeholder="Tax %" value={l.taxRatePct} onChange={(e) => updateLine(i, { taxRatePct: e.target.value })} />
                      </div>
                      {linePriceChecks[i]?.belowStandard && (
                        <p className="text-[11px] text-amber-600">
                          ⚠ Below {customerName}&apos;s standard price of {formatINR(String(linePriceChecks[i]!.stdPrice))} for this product (effective {formatINR(String(linePriceChecks[i]!.effectiveUnit))}).
                        </p>
                      )}
                      <button type="button" onClick={() => removeLine(i)} className="text-xs text-red-500">Remove</button>
                    </div>
                  ))}
                </div>
              </div>

              {cumulativeBelowStandard && (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                  ⚠ These RECD line items total {formatINR(String(cumulative.actual))} against a combined standard price of {formatINR(String(cumulative.standard))} for {customerName} — {formatINR(String(cumulative.standard - cumulative.actual))} below standard. This won&apos;t stop you from creating the invoice.
                </p>
              )}

              {formError && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{formError}</p>}
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                <button type="submit" disabled={saving} className="btn-primary px-4 py-2 text-sm">{saving ? "Creating…" : "Create invoice"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
