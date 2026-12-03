"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Chip, ErrorBox, Loading, useApi } from "@/components/ui";
import { client } from "@/lib/api";
import { openFile, type VendorFile } from "@/lib/files";
import { formatDate, formatDateTime, inr } from "@/lib/format";
import { MAX_UPLOAD_BYTES } from "@/lib/images";
import { countdown, emptyQuote, isPastDue, quoteBody, stateLabel, totalWithGst, type QuoteForm } from "@/lib/rfq";

interface Quote {
  amount: string;
  gstPercent: string | null;
  notes: string | null;
  validUntil: string | null;
  leadTimeDays: number | null;
  status: string;
  revision: number;
}

interface Rfq {
  id: string;
  rfqNumber: string;
  title: string;
  scope: string;
  dueAt: string;
  status: string;
  open: boolean;
  declined: boolean;
  sites: { companyName: string | null; address: string | null; city: string | null }[];
  files: VendorFile[];
  mine: Quote | null;
  myFiles: VendorFile[];
  revisions: { revision: number; amount: string; gstPercent: string | null; createdAt: string }[];
  result: "awarded" | "not_awarded" | null;
}

const formFrom = (q: Quote | null): QuoteForm =>
  q
    ? {
        amount: q.amount,
        gstPercent: q.gstPercent == null ? "" : String(Number(q.gstPercent)),
        leadTimeDays: q.leadTimeDays == null ? "" : String(q.leadTimeDays),
        validUntil: q.validUntil ? new Date(q.validUntil).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : "",
        notes: q.notes ?? "",
      }
    : emptyQuote;

export default function RfqPage() {
  const { id } = useParams<{ id: string }>();
  const { data: rfq, error, reload } = useApi<Rfq>(`/vendor/rfqs/${id}`);
  const [form, setForm] = useState(emptyQuote);
  const [attachment, setAttachment] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [, tick] = useState(0);

  // Prefill once per saved revision, so a reload never overwrites what is being typed.
  const revision = rfq?.mine?.revision;
  useEffect(() => { if (rfq) setForm(formFrom(rfq.mine)); }, [rfq?.id, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!rfq) return <Loading />;

  const open = rfq.open && !isPastDue(rfq.dueAt);
  const state = stateLabel({ ...rfq, open, mine: rfq.mine ? { quoteStatus: rfq.mine.status } : null });
  const live = rfq.mine?.status === "submitted";

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      setMessage(await action());
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = quoteBody(form);
    if (!parsed.ok) return setActionError(parsed.error);
    if (attachment && attachment.size > MAX_UPLOAD_BYTES) return setActionError("The attachment is larger than 4 MB.");
    void run(async () => {
      const fileIds: string[] = [];
      if (attachment) {
        const up = await client.api<{ id: string }>(
          `/vendor/uploads?kind=quote_doc&rfqId=${encodeURIComponent(id)}&fileName=${encodeURIComponent(attachment.name)}`,
          { method: "POST", raw: attachment, contentType: attachment.type },
        );
        fileIds.push(up.id);
      }
      await client.api(`/vendor/rfqs/${id}/quote`, { method: "PUT", body: { ...parsed.body, fileIds } });
      setAttachment(null);
      return "Your quote has been sent.";
    });
  }

  const post = (path: string, done: string, question: string) => {
    if (confirm(question)) void run(async () => { await client.api(`/vendor/rfqs/${id}/${path}`, { method: "POST", body: {} }); return done; });
  };

  const field = (label: string, key: keyof QuoteForm, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} {...props} />
    </label>
  );

  const files = (list: VendorFile[]) => (
    <ul className="flex flex-wrap gap-2">
      {list.map((f) => (
        <li key={f.id}>
          <button type="button" className="chip border-slate-400" onClick={() => openFile(f.id).catch((e: Error) => setActionError(e.message))}>{f.fileName}</button>
        </li>
      ))}
    </ul>
  );

  const parsedNow = quoteBody(form);

  return (
    <>
      <div>
        <p className="font-mono text-xs text-slate-500">{rfq.rfqNumber}</p>
        <h1 className="text-2xl">{rfq.title}</h1>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Chip tone={state.tone}>{state.text}</Chip>
          <span className="text-sm">Quote by {formatDateTime(rfq.dueAt)}</span>
          {open && <span className="text-sm font-semibold" data-testid="countdown">{countdown(rfq.dueAt)}</span>}
        </div>
      </div>

      <section className="card space-y-2">
        <h2 className="text-lg font-semibold">Scope</h2>
        <p className="whitespace-pre-line text-sm">{rfq.scope}</p>
        {rfq.sites.map((s, i) => (
          <p key={i} className="text-sm text-slate-700">{[s.companyName, s.address, s.city].filter(Boolean).join(", ")}</p>
        ))}
        {files(rfq.files)}
      </section>

      {actionError && <p role="alert" className="err">{actionError}</p>}
      {message && <p role="status" className="text-sm text-green-800">{message}</p>}

      {rfq.mine && (
        <section className="card space-y-1 text-sm">
          <h2 className="text-lg font-semibold">Your quote {live ? "" : `(${rfq.mine.status.replace("_", " ")})`}</h2>
          <p>{inr(rfq.mine.amount)} + GST {rfq.mine.gstPercent == null ? "not stated" : `${Number(rfq.mine.gstPercent)}%`} = <b>{inr(totalWithGst(rfq.mine.amount, rfq.mine.gstPercent))}</b></p>
          {rfq.mine.leadTimeDays != null && <p>Lead time: {rfq.mine.leadTimeDays} days</p>}
          {rfq.mine.validUntil && <p>Valid until {formatDate(rfq.mine.validUntil)}</p>}
          {rfq.mine.notes && <p className="whitespace-pre-line">{rfq.mine.notes}</p>}
          {files(rfq.myFiles)}
          {rfq.revisions.length > 1 && (
            <details>
              <summary className="cursor-pointer">Earlier versions</summary>
              {rfq.revisions.map((r) => <p key={r.revision}>#{r.revision}: {inr(r.amount)} · {formatDateTime(r.createdAt)}</p>)}
            </details>
          )}
        </section>
      )}

      {open ? (
        <form onSubmit={submit} className="card space-y-3" noValidate data-testid="quote-form">
          <h2 className="text-lg font-semibold">{live ? "Revise your quote" : "Send your quote"}</h2>
          {field("Amount in ₹, excluding GST", "amount", { inputMode: "decimal", required: true })}
          {field("GST %", "gstPercent", { inputMode: "decimal" })}
          {parsedNow.ok && <p className="text-sm">Total with GST: <b>{inr(totalWithGst(parsedNow.body.amount, parsedNow.body.gstPercent))}</b></p>}
          {field("Lead time in days (optional)", "leadTimeDays", { inputMode: "numeric" })}
          {field("Valid until (optional)", "validUntil", { type: "date" })}
          <label className="block">
            <span className="label">Notes (optional)</span>
            <textarea rows={3} className="input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <label className="block">
            <span className="label">Attachment: PDF or photo, up to 4 MB (optional)</span>
            <input type="file" accept="image/*,application/pdf" className="text-sm" onChange={(e) => setAttachment(e.target.files?.[0] ?? null)} />
          </label>
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Sending…" : live ? "Send revised quote" : "Send quote"}</button>
          <div className="flex gap-2">
            {live && <button type="button" className="btn-secondary flex-1" disabled={busy} onClick={() => post("withdraw", "Your quote has been withdrawn.", "Withdraw your quote?")}>Withdraw</button>}
            {!rfq.declined && <button type="button" className="btn-danger flex-1" disabled={busy} onClick={() => post("decline", "You have declined this request.", "Decline this request? A submitted quote will be withdrawn.")}>Decline</button>}
          </div>
        </form>
      ) : (
        <p className="card text-sm text-slate-700">This request is closed. Quotes can no longer be changed.</p>
      )}
    </>
  );
}
