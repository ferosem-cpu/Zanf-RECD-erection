"use client";

import { useState } from "react";
import { ApiError, client } from "@/lib/api";
import { preparePhoto } from "@/lib/images";
import { confirmBody, type FormFields, type VoiceDraft } from "@/lib/voiceStatus";
import { useApi } from "@/components/ui";
import { VoiceStatus } from "@/components/VoiceStatus";
import { POSTPONE_STATUS_KEY, todayInIndia, tomorrowInIndia } from "@recd/shared";

interface Option {
  id: string;
  key?: string;
  label: string;
}

const empty: FormFields = { stageId: "", statusId: "", comment: "" };

/** Site status update (typed or spoken) with an optional photo, through the same routes app.zanf.org uses. */
export function StatusForm({ siteId, jobId, onPosted }: { siteId: string; jobId: string; onPosted: () => void }) {
  const stages = useApi<Option[]>("/meta/stages").data ?? [];
  const statuses = useApi<Option[]>("/meta/status-options?domain=site_stage").data ?? [];
  const [form, setForm] = useState(empty);
  const [draft, setDraft] = useState<VoiceDraft | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [reopenAsked, setReopenAsked] = useState(false);
  const [reopen, setReopen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [postponedTo, setPostponedTo] = useState(() => tomorrowInIndia());
  const isPostpone = statuses.find((s) => s.id === form.statusId)?.key === POSTPONE_STATUS_KEY;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      // Photo first: if it fails nothing is posted, so nothing is posted twice on retry.
      let fileId: string | null = null;
      if (photo) {
        const blob = await preparePhoto(photo);
        fileId = (await client.api<{ id: string }>(
          `/vendor/uploads?kind=status_photo&jobId=${encodeURIComponent(jobId)}&fileName=${encodeURIComponent(photo.name)}`,
          { method: "POST", raw: blob, contentType: blob.type },
        )).id;
      }
      const extra = { ...(reopen ? { reopen: true } : {}), ...(isPostpone ? { postponedTo } : {}) };
      const event = draft
        ? await client.api<{ id: string }>(`/sites/${siteId}/voice-status`, { method: "POST", body: { ...confirmBody(form, draft), ...extra } })
        : await client.api<{ id: string }>(`/sites/${siteId}/stage-events`, {
            method: "POST",
            body: { stageDefinitionId: form.stageId, statusOptionId: form.statusId, comment: form.comment.trim(), ...extra },
          });
      let linked = true;
      if (fileId) {
        linked = await client.api(`/vendor/files/${fileId}/link`, { method: "POST", body: { stageEventId: event.id } }).then(() => true, () => false);
      }
      setForm(empty);
      setDraft(null);
      setPhoto(null);
      setReopen(false);
      setReopenAsked(false);
      setPostponedTo(tomorrowInIndia());
      setMessage(linked ? "Status posted." : "Status posted. The photo is saved on the job but could not be attached to the update.");
      onPosted();
    } catch (err) {
      if (err instanceof ApiError && err.code === "stage_already_done") setReopenAsked(true);
      setError(err instanceof Error ? err.message : "Could not post the update");
    } finally {
      setBusy(false);
    }
  }

  const select = (label: string, value: string, options: Option[], onChange: (v: string) => void) => (
    <label className="block">
      <span className="label">{label}</span>
      <select required className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  );

  return (
    <form onSubmit={submit} className="card space-y-3" data-testid="status-form">
      <h2 className="text-lg font-semibold">Post site status</h2>
      <p className="text-sm text-slate-600">The customer can see this update. Use job notes for anything meant only for Zan-F.</p>
      <VoiceStatus
        siteId={siteId}
        form={form}
        draft={draft}
        onTranscribed={(next, d) => { setForm(next); setDraft(d); }}
        onDiscard={() => { if (draft) setForm(draft.before); setDraft(null); }}
      />
      {select("Stage", form.stageId, stages, (stageId) => setForm({ ...form, stageId }))}
      {select("Status", form.statusId, statuses, (statusId) => setForm({ ...form, statusId }))}
      {isPostpone && (
        <label className="block">
          <span className="label">Postpone to (date)</span>
          <input type="date" required min={todayInIndia()} className="input" value={postponedTo} onChange={(e) => setPostponedTo(e.target.value)} />
        </label>
      )}
      <label className="block">
        <span className="label">Comment</span>
        <textarea required rows={3} className="input" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
      </label>
      <label className="block">
        <span className="label">Photo (optional)</span>
        <input type="file" accept="image/*" className="text-sm" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        {photo && <span className="block text-xs text-slate-600">{photo.name}</span>}
      </label>
      {reopenAsked && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={reopen} onChange={(e) => setReopen(e.target.checked)} />
          Reopen this stage (it is not really finished)
        </label>
      )}
      {error && <p role="alert" className="err">{error}</p>}
      {message && <p role="status" className="text-sm text-green-800">{message}</p>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? "Posting…" : "Post status"}</button>
    </form>
  );
}
