"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { useAuth } from "@/components/AuthContext";

interface Member {
  id: string;
  name: string;
  email: string | null;
  title: string | null;
  isActive: boolean;
}

const emailNote = (status: string) =>
  status === "sent"
    ? "Invite e-mail sent."
    : status === "skipped_allowlist"
      ? "The account is ready, but the e-mail was held by the test allow-list."
      : "The account is ready, but the invite e-mail could not be sent. Use Re-send invite.";

/** A vendor's users: invite to vendor.zanf.org, re-send the invite, deactivate or reactivate. */
export function VendorMembers({ vendor, onClose }: { vendor: { id: string; name: string }; onClose: () => void }) {
  const { hasPermission } = useAuth();
  const [members, setMembers] = useState<Member[]>([]);
  const [form, setForm] = useState({ name: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api<Member[]>(`/vendors/${vendor.id}/users`).then(setMembers).catch((e) => setError(e instanceof Error ? e.message : "Failed to load users"));
  }
  useEffect(load, [vendor.id]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await action());
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function invite(e: React.FormEvent) {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ emailStatus: string }>(`/vendors/${vendor.id}/users`, { method: "POST", body: JSON.stringify(form) });
      setForm({ name: "", email: "" });
      return emailNote(res.emailStatus);
    });
  }

  const resend = (m: Member) =>
    run(async () => emailNote((await api<{ emailStatus: string }>(`/vendors/${vendor.id}/users/${m.id}/resend-invite`, { method: "POST" })).emailStatus));

  const setActive = (m: Member) =>
    run(async () => {
      await api(`/users/${m.id}/${m.isActive ? "deactivate" : "activate"}`, { method: "PUT" });
      return m.isActive ? "User deactivated." : "User activated.";
    });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()} data-testid="vendor-members">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-lg font-semibold">{vendor.name}: users</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        <p className="mb-3 text-xs text-gray-500">Signs in at vendor.zanf.org with a code sent to their e-mail. No password is needed.</p>

        <ul className="mb-4 divide-y divide-gray-100">
          {members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium truncate">{m.name}{m.isActive ? "" : " (deactivated)"}</p>
                <p className="text-xs text-gray-500 truncate">{m.email ?? "No e-mail"}</p>
              </div>
              <div className="flex gap-2">
                {m.isActive && m.email && (
                  <button disabled={busy} onClick={() => resend(m)} className="rounded-lg border border-gray-300 px-2 py-1 text-xs">Re-send invite</button>
                )}
                {hasPermission("manage_users") && (
                  <button disabled={busy} onClick={() => setActive(m)} className="rounded-lg border border-gray-300 px-2 py-1 text-xs">
                    {m.isActive ? "Deactivate" : "Activate"}
                  </button>
                )}
              </div>
            </li>
          ))}
          {members.length === 0 && <li className="py-2 text-sm text-gray-400">No users yet.</li>}
        </ul>

        <form onSubmit={invite} className="space-y-2">
          <p className="text-xs font-semibold text-gray-500">Invite a user</p>
          <input required placeholder="Name" className="field w-full" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input required type="email" placeholder="E-mail (their sign-in)" className="field w-full" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <button type="submit" disabled={busy} className="btn-primary px-4 py-2 text-sm">{busy ? "Working…" : "Invite user"}</button>
        </form>

        {message && <p className="mt-3 text-sm text-green-700">{message}</p>}
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>
    </div>
  );
}
