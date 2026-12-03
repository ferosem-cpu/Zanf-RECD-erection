"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { StatusForm } from "@/components/StatusForm";
import { Chip, ErrorBox, Loading, useApi } from "@/components/ui";
import { client } from "@/lib/api";
import { openFile, type VendorFile } from "@/lib/files";
import { formatDate, formatDateTime, words } from "@/lib/format";
import { preparePhoto } from "@/lib/images";
import { isOverdue, jobTone, mapsUrl, nextMove, type Job } from "@/lib/jobs";

interface JobDetail extends Job {
  instructions: string | null;
  vendorNotes: string | null;
  products: { name: string; model: string }[];
  events: { id: string; kind: string; toStatus: string | null; note: string | null; by: string; byOwnVendor: boolean; createdAt: string }[];
  files: VendorFile[];
}

interface Timeline {
  events: { id: string; stage: string; status: string; comment: string | null; createdAt: string; byOwnVendor: boolean }[];
}

function SiteTimeline({ siteId, version }: { siteId: string; version: number }) {
  const { data } = useApi<Timeline>(`/vendor/sites/${siteId}/timeline?v=${version}`);
  if (!data || data.events.length === 0) return null;
  return (
    <section className="card">
      <h2 className="mb-2 text-lg font-semibold">Site progress</h2>
      <ul className="space-y-2">
        {data.events.map((e) => (
          <li key={e.id} className="border-l-2 border-steel pl-3 text-sm">
            <p className="font-medium">{e.stage}: {e.status}</p>
            {e.comment && <p className="text-slate-700">{e.comment}</p>}
            <p className="text-xs text-slate-500">{formatDateTime(e.createdAt)}{e.byOwnVendor ? " · your team" : ""}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function JobPage() {
  const { id } = useParams<{ id: string }>();
  const { data: job, error, reload } = useApi<JobDetail>(`/vendor/jobs/${id}`);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!job) return <Loading />;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  const move = nextMove(job.status);
  const maps = mapsUrl(job.site);
  const post = (path: string, body: unknown) => client.api(`/vendor/jobs/${id}${path}`, { method: "POST", body });

  const addNote = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => { await post("/notes", { note }); setNote(""); });
  };

  const addPhoto = (file: File) =>
    run(async () => {
      const blob = await preparePhoto(file);
      await client.api(`/vendor/uploads?kind=job_photo&jobId=${encodeURIComponent(id)}&fileName=${encodeURIComponent(file.name)}`, { method: "POST", raw: blob, contentType: blob.type });
    });

  return (
    <>
      <div>
        <p className="font-mono text-xs text-slate-500">{job.workOrderNumber} · {words(job.taskType)}</p>
        <h1 className="text-2xl">{job.title}</h1>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Chip tone={jobTone(job.status)}>{words(job.status)}</Chip>
          {job.dueDate && <span className={"text-sm " + (isOverdue(job) ? "font-semibold text-red-700" : "")}>Due {formatDate(job.dueDate)}</span>}
          {job.scheduledDate && <span className="text-sm">Scheduled {formatDate(job.scheduledDate)}</span>}
        </div>
      </div>

      {actionError && <p role="alert" className="err">{actionError}</p>}
      {move && (
        <button className="btn-primary w-full" disabled={busy} onClick={() => confirm(`${move.label}?`) && run(() => post("/status", { status: move.to }))}>
          {move.label}
        </button>
      )}

      <section className="card space-y-2">
        <h2 className="text-lg font-semibold">Site</h2>
        <p className="font-medium">{job.site.companyName}</p>
        <p className="text-sm whitespace-pre-line">{job.site.address}{job.site.city ? `, ${job.site.city}` : ""}</p>
        {job.site.currentStage && <p className="text-sm text-slate-600">Current stage: {job.site.currentStage}</p>}
        {maps && <a className="btn-secondary" href={maps} target="_blank" rel="noreferrer">Open in Google Maps</a>}
      </section>

      {(job.instructions || job.vendorNotes || job.products.length > 0) && (
        <section className="card space-y-2 text-sm">
          {job.products.length > 0 && <p><b>Equipment:</b> {job.products.map((p) => `${p.name} (${p.model})`).join(", ")}</p>}
          {job.instructions && <p className="whitespace-pre-line"><b>Instructions:</b> {job.instructions}</p>}
          {job.vendorNotes && <p className="whitespace-pre-line"><b>Notes from Zan-F:</b> {job.vendorNotes}</p>}
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="text-lg font-semibold">Job notes and photos</h2>
        <p className="text-sm text-slate-600">Only your team and Zan-F staff see these.</p>
        <form onSubmit={addNote} className="space-y-2">
          <textarea required rows={2} className="input" aria-label="Note" placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn-secondary w-full" disabled={busy}>Add note</button>
        </form>
        <label className="btn-secondary w-full cursor-pointer">
          Add photo
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            disabled={busy}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addPhoto(f); }}
          />
        </label>
        {job.files.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {job.files.map((f) => (
              <li key={f.id}>
                <button className="chip border-slate-400" onClick={() => openFile(f.id).catch((e: Error) => setActionError(e.message))}>{f.fileName}</button>
              </li>
            ))}
          </ul>
        )}
        <ul className="space-y-1">
          {[...job.events].reverse().map((e) => (
            <li key={e.id} className="text-sm">
              <b>{e.by}</b> {e.kind === "status" ? `set the job to ${words(e.toStatus ?? "").toLowerCase()}` : e.kind === "photo" ? "added a photo" : "noted"}
              {e.note ? `: ${e.note}` : ""}
              <span className="text-xs text-slate-500"> · {formatDateTime(e.createdAt)}</span>
            </li>
          ))}
        </ul>
      </section>

      {job.canPostSiteStatus && job.status !== "cancelled" && (
        <StatusForm siteId={job.site.id} jobId={job.id} onPosted={() => { setVersion((v) => v + 1); reload(); }} />
      )}
      <SiteTimeline siteId={job.site.id} version={version} />
    </>
  );
}
