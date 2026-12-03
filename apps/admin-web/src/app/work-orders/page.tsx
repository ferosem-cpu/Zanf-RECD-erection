"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";
import { WORK_ORDER_STATUS } from "@recd/shared";
import { DataTable } from "@/components/DataTable";
import { emptyVendorJob, VendorJobFields, type VendorOption } from "@/components/VendorJobFields";
import { VendorJobTimeline } from "@/components/VendorJobTimeline";
import { assigneesFor, dueDateToIso, formatDueDate, isoToDateInput } from "@/lib/vendorJobs";

interface ProductRef {
  id: string;
  name: string;
  model: string;
}

interface WorkOrderRow {
  id: string;
  workOrderNumber: string;
  taskType: string;
  title: string;
  instructions: string | null;
  status: string;
  scheduledDate: string | null;
  completionNotes: string | null;
  completionPhotoUrl: string | null;
  site: { address: string | null; companyName: string | null; order: { customer: { name: string } } };
  assignedTo: { id: string; name: string } | null;
  // Returned to work-order managers only.
  vendor?: { id: string; name: string } | null;
  dueDate?: string | null;
  vendorNotes?: string | null;
  createdBy: { id: string; name: string };
  products: { product: ProductRef }[];
}

interface Assignee {
  id: string;
  name: string;
  vendorId: string | null;
  role: { name: string };
}

interface SiteOption {
  id: string;
  address: string | null;
  companyName: string | null;
  order: { customer: { name: string }; product: ProductRef | null; lineItems: { product: ProductRef }[] };
}

// Same "base product + extra units added as line items" shape as sites/page.tsx's own
// allProducts helper - deduped by id since the same product could in principle appear both
// as the base product and as a line item.
function siteProducts(site: SiteOption | undefined): ProductRef[] {
  if (!site) return [];
  const all = [...(site.order.product ? [site.order.product] : []), ...site.order.lineItems.map((li) => li.product)];
  const seen = new Set<string>();
  return all.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

const STATUS_VALUES = Object.values(WORK_ORDER_STATUS);

function pretty(s: string) {
  return s.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function statusBadge(status: string) {
  if (status === "completed") return "status-pill status-pill-success";
  if (status === "cancelled") return "status-pill status-pill-error";
  return "status-pill status-pill-warning";
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const today = () => new Date().toISOString().slice(0, 10);

export default function WorkOrdersPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_work_orders");

  const [workOrders, setWorkOrders] = useState<WorkOrderRow[]>([]);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [sites, setSites] = useState<SiteOption[]>([]);
  const [taskTypes, setTaskTypes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Create modal (managers)
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState({
    siteId: "",
    taskType: "installation",
    title: "",
    instructions: "",
    scheduledDate: today(),
    assignedToId: "",
  });
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [vendorJob, setVendorJob] = useState(emptyVendorJob);
  const [editVendorJob, setEditVendorJob] = useState(emptyVendorJob);

  // Edit/status modal (managers + assignees)
  const [editing, setEditing] = useState<WorkOrderRow | null>(null);
  const [editForm, setEditForm] = useState({ status: "", assignedToId: "", completionNotes: "" });
  const [completionPhoto, setCompletionPhoto] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  function load() {
    api<WorkOrderRow[]>("/work-orders").then(setWorkOrders).catch((err) => setError(err instanceof Error ? err.message : "Failed to load work orders"));
    if (canManage) {
      api<Assignee[]>("/work-orders/assignees").then(setAssignees).catch(() => {});
      api<VendorOption[]>("/work-orders/vendors").then(setVendors).catch(() => {});
      api<SiteOption[]>("/sites").then(setSites).catch(() => {});
      api<string[]>("/meta/work-order-task-types").then(setTaskTypes).catch(() => {});
    }
  }

  useEffect(load, [canManage]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      if (!form.siteId) throw new Error("Please choose a site");
      if (!form.title.trim()) throw new Error("Please enter a title");

      await api("/work-orders", {
        method: "POST",
        body: JSON.stringify({
          siteId: form.siteId,
          taskType: form.taskType,
          title: form.title,
          instructions: form.instructions || undefined,
          scheduledDate: form.scheduledDate ? new Date(form.scheduledDate).toISOString() : undefined,
          assignedToId: form.assignedToId || undefined,
          productIds: selectedProductIds,
          vendorId: vendorJob.vendorId || undefined,
          dueDate: dueDateToIso(vendorJob.dueDate) ?? undefined,
          vendorNotes: vendorJob.vendorId ? vendorJob.vendorNotes || undefined : undefined,
        }),
      });
      setOpen(false);
      setForm((f) => ({ ...f, title: "", instructions: "", assignedToId: "" }));
      setSelectedProductIds([]);
      setVendorJob(emptyVendorJob);
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to create work order");
    } finally {
      setSaving(false);
    }
  }

  function openEditor(w: WorkOrderRow) {
    setEditing(w);
    setEditError(null);
    setCompletionPhoto(null);
    setEditVendorJob({ vendorId: w.vendor?.id ?? "", dueDate: isoToDateInput(w.dueDate), vendorNotes: w.vendorNotes ?? "" });
    setEditForm({
      status: w.status,
      assignedToId: w.assignedTo?.id ?? "",
      completionNotes: w.completionNotes ?? "",
    });
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const body: Record<string, unknown> = { status: editForm.status };
      if (canManage) {
        // Send only what changed, so saving a status never re-assigns or re-notifies anyone.
        if (editForm.assignedToId !== (editing.assignedTo?.id ?? "")) body.assignedToId = editForm.assignedToId || null;
        if (editVendorJob.vendorId !== (editing.vendor?.id ?? "")) body.vendorId = editVendorJob.vendorId || null;
        if (editVendorJob.dueDate !== isoToDateInput(editing.dueDate)) body.dueDate = dueDateToIso(editVendorJob.dueDate);
        if (editVendorJob.vendorNotes !== (editing.vendorNotes ?? "")) body.vendorNotes = editVendorJob.vendorNotes || null;
      }
      if (editForm.status === editing.status) delete body.status;
      if (editForm.status === "completed") {
        body.completionNotes = editForm.completionNotes || undefined;
        if (completionPhoto) body.completionPhotoUrl = completionPhoto;
      }
      await api(`/work-orders/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      setEditing(null);
      load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to update work order");
    } finally {
      setEditSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl" data-testid="work-orders-page">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>Work Orders</h1>
          <p className="mt-1 text-sm text-gray-500">
            {canManage ? "Dispatch and track field tasks at each site." : "Tasks assigned to you. Update status as you work them."}
          </p>
        </div>
        {canManage && (
          <button
            data-testid="work-orders-new-button"
            onClick={() => setOpen(true)}
            className="btn-primary px-4 py-2 text-sm self-start sm:self-auto"
          >
            + New work order
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}

      <DataTable
        storageKey="work-orders"
        title="Work Orders"
        rows={workOrders}
        rowKey={(w) => w.id}
        emptyMessage="No work orders yet."
        columns={[
          { key: "workOrderNumber", label: "WO #", accessor: (w) => w.workOrderNumber, filterType: "text", alwaysVisible: true, render: (w) => <span className="font-mono text-xs font-semibold">{w.workOrderNumber}</span> },
          { key: "customer", label: "Customer", accessor: (w) => w.site.order.customer.name },
          {
            key: "site",
            label: "Site",
            accessor: (w) => w.site.companyName ?? w.site.address ?? "",
            filterType: "text",
          },
          {
            key: "products",
            label: "Products",
            accessor: (w) => w.products.map((p) => `${p.product.name} (${p.product.model})`).join(", "),
            accessorList: (w) => w.products.map((p) => `${p.product.name} (${p.product.model})`),
            defaultVisible: false,
          },
          { key: "task", label: "Task", accessor: (w) => w.title, filterType: "text" },
          { key: "type", label: "Type", accessor: (w) => pretty(w.taskType) },
          { key: "status", label: "Status", accessor: (w) => pretty(w.status), render: (w) => <span className={statusBadge(w.status)}>{pretty(w.status)}</span> },
          { key: "assignedTo", label: "Assigned to", accessor: (w) => w.assignedTo?.name ?? "Unassigned" },
          ...(canManage
            ? [
                { key: "vendor", label: "Vendor", accessor: (w: WorkOrderRow) => w.vendor?.name ?? "None" },
                { key: "dueDate", label: "Due", accessor: (w: WorkOrderRow) => formatDueDate(w.dueDate) },
              ]
            : []),
          {
            key: "action",
            label: "Action",
            align: "right",
            alwaysVisible: true,
            filterable: false,
            render: (w) => (
              <button
                onClick={() => openEditor(w)}
                className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium hover:bg-gray-50"
              >
                {canManage ? "Manage" : "Update"}
              </button>
            ),
          },
        ]}
      >
        {(filteredWorkOrders) => (
          <div className="cards-mobile" data-testid="work-orders-mobile-cards">
            {filteredWorkOrders.length === 0 ? (
              <div className="card p-6 text-center text-sm text-gray-400">
                {workOrders.length === 0 ? "No work orders yet." : "No rows match the current filters."}
              </div>
            ) : (
              filteredWorkOrders.map((w) => (
                <div key={w.id} className="data-card" data-testid={`work-order-card-${w.workOrderNumber}`}>
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <span className="font-mono text-xs font-semibold text-gray-900">{w.workOrderNumber}</span>
                    <span className={statusBadge(w.status)}>{pretty(w.status)}</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-900 truncate">{w.title}</p>
                  <p className="text-xs text-gray-500 truncate">
                    {w.site.order.customer.name}
                    {w.site.companyName || w.site.address ? ` — ${w.site.companyName ?? w.site.address}` : ""} · {pretty(w.taskType)}
                  </p>
                  <p className="text-xs text-gray-500 mt-1">Assigned: {w.assignedTo?.name ?? "Unassigned"}</p>
                  {w.vendor && (
                    <p className="text-xs text-gray-500">Vendor: {w.vendor.name}{w.dueDate ? ` · due ${formatDueDate(w.dueDate)}` : ""}</p>
                  )}
                  <button
                    onClick={() => openEditor(w)}
                    className="mt-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-xs font-semibold hover:bg-gray-50"
                    data-testid={`work-order-action-${w.workOrderNumber}`}
                  >
                    {canManage ? "Manage" : "Update"}
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </DataTable>

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold">New work order</h3>
              <button onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>
            <form onSubmit={submit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Site</label>
                <select
                  required
                  className="field w-full"
                  value={form.siteId}
                  onChange={(e) => {
                    const siteId = e.target.value;
                    const products = siteProducts(sites.find((s) => s.id === siteId));
                    setForm({ ...form, siteId });
                    setSelectedProductIds(products.length === 1 ? [products[0].id] : []);
                  }}
                >
                  <option value="">Select a site</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.order.customer.name}
                      {s.companyName ? ` — ${s.companyName}` : ""}
                      {s.address ? ` (${s.address})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              {(() => {
                const products = siteProducts(sites.find((s) => s.id === form.siteId));
                if (products.length === 0) return null;
                if (products.length === 1) {
                  return (
                    <p className="text-xs text-gray-500">
                      Product: <span className="font-medium text-gray-700">{products[0].name} ({products[0].model})</span> - only product at this site, auto-selected.
                    </p>
                  );
                }
                return (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">Product(s)</label>
                    <div className="space-y-1">
                      {products.map((p) => (
                        <label key={p.id} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={selectedProductIds.includes(p.id)}
                            onChange={(e) =>
                              setSelectedProductIds((ids) =>
                                e.target.checked ? [...ids, p.id] : ids.filter((id) => id !== p.id),
                              )
                            }
                          />
                          {p.name} <span className="text-gray-400 font-mono text-xs">{p.model}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Task type</label>
                  <select className="field w-full" value={form.taskType} onChange={(e) => setForm({ ...form, taskType: e.target.value })}>
                    {taskTypes.map((t) => (
                      <option key={t} value={t}>{pretty(t)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Scheduled date</label>
                  <input type="date" className="field w-full" value={form.scheduledDate} onChange={(e) => setForm({ ...form, scheduledDate: e.target.value })} />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Title</label>
                <input required placeholder="e.g. Install RECD unit" className="field w-full" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Instructions</label>
                <textarea rows={3} className="field w-full" value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
              </div>

              <VendorJobFields
                value={vendorJob}
                vendors={vendors}
                onChange={(v) => {
                  if (v.vendorId !== vendorJob.vendorId) setForm((f) => ({ ...f, assignedToId: "" }));
                  setVendorJob(v);
                }}
              />

              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Assign to</label>
                <select className="field w-full" value={form.assignedToId} onChange={(e) => setForm({ ...form, assignedToId: e.target.value })}>
                  <option value="">{vendorJob.vendorId ? "Anyone at the vendor" : "Unassigned (save as draft)"}</option>
                  {assigneesFor(assignees, vendorJob.vendorId).map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.role.name})</option>
                  ))}
                </select>
              </div>

              {formError && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{formError}</p>}

              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">Cancel</button>
                <button type="submit" disabled={saving} className="btn-primary px-4 py-2 text-sm">{saving ? "Creating…" : "Create work order"}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-semibold">{editing.workOrderNumber}</h3>
                <p className="text-xs text-gray-500">{editing.title}</p>
              </div>
              <button onClick={() => setEditing(null)} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>

            {editing.instructions && (
              <p className="mb-4 rounded-lg bg-gray-50 p-3 text-sm text-gray-700 border border-gray-100">{editing.instructions}</p>
            )}

            {canManage && <VendorJobTimeline workOrderId={editing.id} />}

            <form onSubmit={saveEdit} className="space-y-4">
              {canManage && (
                <VendorJobFields
                  value={editVendorJob}
                  vendors={vendors}
                  onChange={(v) => {
                    if (v.vendorId !== editVendorJob.vendorId) setEditForm((f) => ({ ...f, assignedToId: "" }));
                    setEditVendorJob(v);
                  }}
                />
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Status</label>
                  <select className="field w-full" value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
                    {STATUS_VALUES.map((s) => (
                      <option key={s} value={s}>{pretty(s)}</option>
                    ))}
                  </select>
                </div>
                {canManage && (
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">Assign to</label>
                    <select className="field w-full" value={editForm.assignedToId} onChange={(e) => setEditForm({ ...editForm, assignedToId: e.target.value })}>
                      <option value="">{editVendorJob.vendorId ? "Anyone at the vendor" : "Unassigned"}</option>
                      {assigneesFor(assignees, editVendorJob.vendorId).map((a) => (
                        <option key={a.id} value={a.id}>{a.name} ({a.role.name})</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {editForm.status === "completed" && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">Completion notes</label>
                    <textarea rows={3} className="field w-full" value={editForm.completionNotes} onChange={(e) => setEditForm({ ...editForm, completionNotes: e.target.value })} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-500 mb-1">Completion photo</label>
                    <input
                      type="file"
                      accept="image/*"
                      className="field w-full"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (file) setCompletionPhoto(await fileToDataUrl(file));
                      }}
                    />
                    {(completionPhoto || editing.completionPhotoUrl) && (
                      <img src={completionPhoto ?? editing.completionPhotoUrl ?? undefined} alt="Completion" className="mt-2 h-24 w-full rounded object-cover" />
                    )}
                  </div>
                </>
              )}

              {editError && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{editError}</p>}

              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
                <button type="submit" disabled={editSaving} className="btn-primary px-4 py-2 text-sm">{editSaving ? "Saving…" : "Save"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
