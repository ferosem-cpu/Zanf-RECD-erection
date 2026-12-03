/** RFQ deadline display and quote form checks. The server clock decides; this only mirrors it for the screen. */
export interface RfqListItem {
  id: string;
  rfqNumber: string;
  title: string;
  dueAt: string;
  status: string;
  open: boolean;
  declined: boolean;
  mine: { quoteStatus: string; amount: string; revision: number } | null;
  result: "awarded" | "not_awarded" | null;
}

export function isPastDue(dueAt: string, now = Date.now()): boolean {
  return now >= new Date(dueAt).getTime();
}

/** "2 days 3 hours left", "45 minutes left" or "Closed". */
export function countdown(dueAt: string, now = Date.now()): string {
  const ms = new Date(dueAt).getTime() - now;
  if (ms <= 0) return "Closed";
  const minutes = Math.floor(ms / 60_000);
  const [days, hours, mins] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
  const part = (n: number, unit: string) => (n ? `${n} ${unit}${n === 1 ? "" : "s"}` : "");
  const text = days ? [part(days, "day"), part(hours, "hour")] : [part(hours, "hour"), part(mins, "minute")];
  return (text.filter(Boolean).join(" ") || "Less than a minute") + " left";
}

export function stateLabel(r: { open: boolean; status: string; declined: boolean; result: string | null; mine: { quoteStatus: string } | null }): { text: string; tone: "good" | "warn" | "bad" | "plain" } {
  if (r.result === "awarded") return { text: "Awarded to you", tone: "good" };
  if (r.status === "cancelled") return { text: "Cancelled", tone: "bad" };
  if (r.result === "not_awarded") return { text: "Not awarded", tone: "plain" };
  if (r.declined) return { text: "You declined", tone: "plain" };
  if (r.mine?.quoteStatus === "submitted") return { text: "Quote sent", tone: "good" };
  if (r.mine?.quoteStatus === "withdrawn") return { text: "Quote withdrawn", tone: "warn" };
  return r.open ? { text: "Awaiting your quote", tone: "warn" } : { text: "Closed", tone: "plain" };
}

export interface QuoteForm {
  amount: string;
  gstPercent: string;
  leadTimeDays: string;
  /** yyyy-mm-dd, India calendar date. */
  validUntil: string;
  notes: string;
}

export const emptyQuote: QuoteForm = { amount: "", gstPercent: "18", leadTimeDays: "", validUntil: "", notes: "" };

export type QuoteBody = { amount: number; gstPercent: number | null; leadTimeDays: number | null; validUntil: string | null; notes: string | null };

/** Checks the form and builds the request body, or says what is wrong. */
export function quoteBody(f: QuoteForm): { ok: true; body: QuoteBody } | { ok: false; error: string } {
  const amount = Number(f.amount.replace(/[,\s]/g, ""));
  if (!f.amount.trim() || !Number.isFinite(amount) || amount <= 0) return { ok: false, error: "Enter the amount in rupees, excluding GST." };
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return { ok: false, error: "Use at most two decimal places." };
  const gst = f.gstPercent.trim() === "" ? null : Number(f.gstPercent);
  if (gst !== null && (!Number.isFinite(gst) || gst < 0 || gst > 100)) return { ok: false, error: "GST % must be between 0 and 100." };
  const lead = f.leadTimeDays.trim() === "" ? null : Number(f.leadTimeDays);
  if (lead !== null && (!Number.isInteger(lead) || lead < 0 || lead > 3650)) return { ok: false, error: "Lead time is a whole number of days." };
  return {
    ok: true,
    body: {
      amount,
      gstPercent: gst,
      leadTimeDays: lead,
      validUntil: f.validUntil ? new Date(`${f.validUntil}T23:59:00+05:30`).toISOString() : null,
      notes: f.notes.trim() || null,
    },
  };
}

export function totalWithGst(amount: string | number, gstPercent: string | number | null | undefined): number {
  return Math.round(Math.round(Number(amount) * 100) * (1 + Number(gstPercent ?? 0) / 100)) / 100;
}
