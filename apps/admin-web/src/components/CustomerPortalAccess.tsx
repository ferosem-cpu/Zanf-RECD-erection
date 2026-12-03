"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { accessLabel, locationOptions, normaliseMobile, addUserHint, assignableSites, assignHint, addLocationHint, assignReady, movingSites, unassignable, unassignHint, shortAddress, fullAddress, type LocationRow, type CustomerSiteRow } from "@/lib/customerLocations";

interface Contact { id: string; name: string; email: string | null; phone: string | null; isActive: boolean; customerLocationId: string | null }

/** Customer Portal access for one customer: its locations (branches) and the people who sign in to the portal, each limited to one location or none (= customer admin). */
export function CustomerPortalAccess({ customerId, canManage }: { customerId: string; canManage: boolean }) {
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newLoc, setNewLoc] = useState("");
  const [mob, setMob] = useState<Record<string, string>>({});
  const [sites, setSites] = useState<CustomerSiteRow[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [siteSearch, setSiteSearch] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [nu, setNu] = useState({ name: "", email: "", phone: "", customerLocationId: "" });

  const userHint = addUserHint(nu);
  const visibleSites = assignableSites(sites, showAll, siteSearch);
  const locHint = addLocationHint(newLoc, locations);
  const activeCount = locations.filter((l) => l.active).length;
  // A location deactivated after it was chosen drops out of the dropdown, so it must not stay chosen.
  const targetLoc = locations.find((l) => l.id === target && l.active);
  const assignMsg = assignHint(targetLoc?.id ?? "", picked.length, activeCount);
  const unassignIds = unassignable(sites, picked);
  const unassignMsg = unassignHint(sites, picked, showAll);
  const load = useCallback(async () => {
    try {
      const [l, c, s] = await Promise.all([api<LocationRow[]>("/customers/" + customerId + "/locations"), api<Contact[]>("/customers/" + customerId + "/contacts"), api<CustomerSiteRow[]>("/customers/" + customerId + "/sites")]);
      setLocations(l); setContacts(c); setSites(s);
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load portal access"); }
  }, [customerId]);
  useEffect(() => { if (canManage) void load(); }, [load, canManage]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); await load(); } catch (e) { setErr(e instanceof Error ? e.message : "Something went wrong"); } finally { setBusy(false); }
  }
  const put = (url: string, body: unknown) => api(url, { method: "PUT", body: JSON.stringify(body) });
  const plural = (n: number) => n + " site" + (n === 1 ? "" : "s");

  function assign() {
    if (!targetLoc) return;
    const moving = movingSites(sites, picked, targetLoc.id);
    if (moving.length) {
      const from = [...new Set(moving.map((s) => locations.find((l) => l.id === s.customerLocationId)?.name ?? "another location"))].join(", ");
      if (!window.confirm(plural(moving.length) + " of those selected already " + (moving.length === 1 ? "belongs" : "belong") + " to another location (" + from + "). Move to " + targetLoc.name + "?")) return;
    }
    setNote(null);
    void run(async () => { const r = await put("/customers/" + customerId + "/locations/" + targetLoc.id + "/sites", { siteIds: picked }) as { assigned: number; location: string }; setNote(plural(r.assigned) + " assigned to " + r.location + "."); setPicked([]); });
  }

  function unassign() {
    if (!window.confirm("Remove the location from " + plural(unassignIds.length) + "? Only customer admins will see " + (unassignIds.length === 1 ? "it" : "them") + " until assigned again.")) return;
    setNote(null);
    void run(async () => { const r = await put("/customers/" + customerId + "/sites/unassign", { siteIds: unassignIds }) as { unassigned: number }; setNote(plural(r.unassigned) + " no longer " + (r.unassigned === 1 ? "has" : "have") + " a location."); setPicked([]); });
  }

  // The API refuses to even list this data without manage_orders, so say why instead of showing empty lists and "Forbidden".
  if (!canManage) return (
    <section className="card p-5 space-y-1" data-testid="customer-portal-access">
      <h2 className="text-sm font-semibold">Customer Portal access</h2>
      <p className="text-xs text-gray-600">Not available for your role: viewing and managing portal access needs the &quot;Create / manage orders&quot; permission (Super Admin, Owner / Admin, Management, Sales).</p>
    </section>
  );

  return (
    <section className="card p-5 space-y-5" data-testid="customer-portal-access">
      <div>
        <h2 className="text-sm font-semibold">Customer Portal access</h2>
        <p className="text-xs text-gray-500">A portal user with no location is a customer admin and sees every site of this customer. A user with a location sees only that location&apos;s sites, orders and complaints.</p>
      </div>
      {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</div>}

      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Locations</h3>
        {locations.length === 0 && <p className="text-sm text-gray-400">No locations yet. Add one for each branch or plant (for example Bangalore, Mangalore, Mysore).</p>}
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
          {locations.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className={"font-medium " + (l.active ? "" : "text-gray-400 line-through")}>{l.name}</span>
              <span className="text-xs text-gray-400">{l.userCount ?? 0} user{l.userCount === 1 ? "" : "s"} · {l.siteCount ?? 0} site{l.siteCount === 1 ? "" : "s"}</span>
              {!l.active && <span className="badge">Deactivated</span>}
              <span className="ml-auto flex gap-2">
                  <button type="button" className="text-xs font-medium text-[var(--theme-accent)] disabled:opacity-50" disabled={busy}
                    onClick={() => { const n = window.prompt("Rename location", l.name); if (n && n.trim() && n.trim() !== l.name) void run(() => put("/customers/" + customerId + "/locations/" + l.id, { name: n.trim() })); }}>Rename</button>
                  <button type="button" className="text-xs font-medium text-gray-600 disabled:opacity-50" disabled={busy}
                    onClick={() => { if (l.active && !window.confirm("Deactivate " + l.name + "? Its portal users will not be able to sign in until it is reactivated or they are moved.")) return; void run(() => put("/customers/" + customerId + "/locations/" + l.id, { active: !l.active })); }}>{l.active ? "Deactivate" : "Reactivate"}</button>
                </span>
            </li>))}
        </ul>
        <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (locHint) return; void run(async () => { await api("/customers/" + customerId + "/locations", { method: "POST", body: JSON.stringify({ name: newLoc.trim() }) }); setNewLoc(""); }); }}>
            <input className="input flex-1" placeholder="New location name, e.g. Bangalore" value={newLoc} maxLength={80} onChange={(e) => setNewLoc(e.target.value)} aria-label="New location name" aria-describedby="add-location-hint" />
            <button className="btn-primary px-4 py-2 text-sm" disabled={busy || !!locHint}>Add location</button>
            <p id="add-location-hint" className={"w-full text-xs " + (locHint ? "text-gray-600" : "text-green-700")}>{locHint || "Ready: add " + newLoc.trim() + "."}</p>
          </form>
      </div>

      <div className="space-y-2" data-testid="assign-sites">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Assign sites to a location</h3>
        <p className="text-xs text-gray-500">Existing sites with no location are visible to customer admins only. Tick the sites that belong to a location, pick it and press Assign. To take a location off sites, show sites that already have one, tick them and press Remove location.</p>
        {note && <p className="text-xs text-green-700" role="status">{note}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <input className="input !py-1 text-xs w-48" placeholder="Search site, address or order" value={siteSearch} onChange={(e) => setSiteSearch(e.target.value)} aria-label="Search sites by name, address, order or product" />
          <label className="flex items-center gap-1 text-xs text-gray-600"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />Show sites that already have a location</label>
        </div>
        {visibleSites.length === 0 ? <p className="text-sm text-gray-400">{showAll ? "No sites." : "Every site already has a location."}</p> : (
          <ul className="max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
            {visibleSites.map((s) => (
              <li key={s.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <input type="checkbox" checked={picked.includes(s.id)} aria-label={"Select " + s.name} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />
                <span className="font-medium">{s.name}</span>
                <span className="text-xs text-gray-500">{s.orderNumber ?? ""}{s.product ? " · " + s.product : ""}{s.stage ? " · " + s.stage : ""}</span>
                {shortAddress(s) && <span className="text-xs text-gray-700" title={fullAddress(s)}>{shortAddress(s)}</span>}
                <span className="ml-auto text-xs text-gray-500">{s.customerLocationId ? (locations.find((l) => l.id === s.customerLocationId)?.name ?? "Location") : "No location"}</span>
              </li>))}
          </ul>)}
        <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="text-xs font-medium text-[var(--theme-accent)]" onClick={() => setPicked([...new Set([...picked, ...visibleSites.map((s) => s.id)])])}>Select all shown</button>
            {picked.length > 0 && <button type="button" className="text-xs font-medium text-gray-600" onClick={() => setPicked([])}>Clear selection ({picked.length})</button>}
            <label className="text-xs text-gray-500" htmlFor="assign-target">Location</label>
            <select id="assign-target" className="input !py-1 text-xs" value={targetLoc?.id ?? ""} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose location</option>
              {locationOptions(locations).filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={busy || !!assignMsg} aria-describedby="assign-hint" onClick={assign}>Assign {picked.length || ""} selected</button>
            <button type="button" className="btn-secondary px-4 py-2 text-sm" disabled={busy || !!unassignMsg} aria-describedby="unassign-hint" onClick={unassign}>Remove location from {unassignIds.length || ""} selected</button>
            <p id="assign-hint" className={"w-full text-xs " + (assignMsg ? "text-gray-600" : "text-green-700")}>{assignMsg || assignReady(targetLoc!.name, picked.length)}</p>
            <p id="unassign-hint" className={"w-full text-xs " + (unassignMsg ? "text-gray-600" : "text-green-700")}>{unassignMsg || "Ready: remove the location from " + plural(unassignIds.length) + "."}</p>
          </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Portal users</h3>
        {contacts.length === 0 && <p className="text-sm text-gray-400">No portal users yet.</p>}
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
          {contacts.map((c) => (
            <li key={c.id} className="space-y-1 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className={"font-medium " + (c.isActive ? "" : "text-gray-400 line-through")}>{c.name}</span>
                <span className="text-xs text-gray-500">{c.email ?? "no e-mail"} · {c.phone ? c.phone : "no mobile"}</span>
                {!c.isActive && <span className="badge">Inactive</span>}
                <span className="ml-auto text-xs text-gray-500">{accessLabel(locations, c.customerLocationId)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                  <label className="text-xs text-gray-500" htmlFor={"loc-" + c.id}>Location</label>
                  <select id={"loc-" + c.id} className="input !py-1 text-xs" value={c.customerLocationId ?? ""} disabled={busy}
                    onChange={(e) => void run(() => put("/customers/" + customerId + "/contacts/" + c.id, { customerLocationId: e.target.value || null }))}>
                    <option value="">None - customer admin (all locations)</option>
                    {locationOptions(locations, c.customerLocationId).map((l) => <option key={l.id} value={l.id}>{l.name}{l.active ? "" : " (deactivated)"}</option>)}
                  </select>
                  <label className="text-xs text-gray-500" htmlFor={"mob-" + c.id}>Mobile (WhatsApp)</label>
                  <input id={"mob-" + c.id} className="input !py-1 text-xs w-36" placeholder="10-digit mobile" value={mob[c.id] ?? c.phone ?? ""} disabled={busy}
                    onChange={(e) => setMob({ ...mob, [c.id]: e.target.value })} />
                  <button type="button" className="text-xs font-medium text-[var(--theme-accent)] disabled:opacity-50" disabled={busy || (mob[c.id] ?? c.phone ?? "") === (c.phone ?? "")}
                    onClick={() => { const n = normaliseMobile(mob[c.id] ?? ""); if (n === null) { setErr("Enter a valid 10-digit Indian mobile number (starts with 6-9), or leave it blank to remove it."); return; }
                      void run(async () => { await put("/customers/" + customerId + "/contacts/" + c.id, { phone: n }); setMob((m) => { const x = { ...m }; delete x[c.id]; return x; }); }); }}>Save mobile</button>
                  <button type="button" className="text-xs font-medium text-gray-600 disabled:opacity-50" disabled={busy}
                    onClick={() => void run(() => put("/customers/" + customerId + "/contacts/" + c.id, { isActive: !c.isActive }))}>{c.isActive ? "Deactivate user" : "Reactivate user"}</button>
                </div>
            </li>))}
        </ul>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); const m = normaliseMobile(nu.phone); if (m === null) { setErr("Enter a valid 10-digit Indian mobile number (starts with 6-9), or leave it blank."); return; } void run(async () => {
            await api("/customers/" + customerId + "/contacts", { method: "POST", body: JSON.stringify({ name: nu.name.trim(), email: nu.email.trim(), ...(m ? { phone: m } : {}), customerLocationId: nu.customerLocationId || null }) });
            setNu({ name: "", email: "", phone: "", customerLocationId: "" });
          }); }}>
            <label className="block text-xs text-gray-600">Name
              <input className="input mt-1" placeholder="Full name" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} required />
            </label>
            <label className="block text-xs text-gray-600">E-mail (used to sign in)
              <input className="input mt-1" type="email" placeholder="name@company.com" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} required />
            </label>
            <label className="block text-xs text-gray-600">Mobile (WhatsApp) - optional
              <input className="input mt-1" inputMode="tel" placeholder="10-digit mobile, e.g. 98xxxxxxxx" value={nu.phone} onChange={(e) => setNu({ ...nu, phone: e.target.value })} />
            </label>
            <label className="block text-xs text-gray-600">Location
              <select className="input mt-1" value={nu.customerLocationId} onChange={(e) => setNu({ ...nu, customerLocationId: e.target.value })}>
                <option value="">No location - customer admin</option>
                {locationOptions(locations).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            <button className="btn-primary px-4 py-2 text-sm sm:col-span-2" disabled={busy || !!userHint} aria-describedby="add-user-hint">Add portal user</button>
            <p id="add-user-hint" className={"text-xs sm:col-span-2 " + (userHint ? "text-gray-600" : "text-green-700")}>{userHint || "Ready: add " + nu.name.trim() + " as a portal user."}</p>
          </form>
      </div>
    </section>
  );
}
