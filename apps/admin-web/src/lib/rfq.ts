// Pure helpers for the RFQ screens. Deadlines are India date and time; the API's clock enforces them.

export interface ComparableQuote {
  id: string;
  amount: string | number;
  gstPercent: string | number | null;
  status: string;
}

/** Amount including GST, to the paisa. */
export function totalWithGst(amount: string | number, gstPercent: string | number | null | undefined): number {
  const paise = Math.round(Number(amount) * 100);
  return Math.round(paise * (1 + Number(gstPercent ?? 0) / 100)) / 100;
}

/** Cheapest first by total; withdrawn quotes go last and are never "lowest". */
export function compareQuotes<T extends ComparableQuote>(quotes: T[]): { quote: T; total: number; lowest: boolean }[] {
  const rows = quotes.map((quote) => ({ quote, total: totalWithGst(quote.amount, quote.gstPercent), live: quote.status !== "withdrawn" }));
  const min = Math.min(...rows.filter((r) => r.live).map((r) => r.total));
  return rows
    .sort((a, b) => Number(b.live) - Number(a.live) || a.total - b.total)
    .map((r) => ({ quote: r.quote, total: r.total, lowest: r.live && r.total === min }));
}

/** Value of a datetime-local input (read as India time) -> ISO instant. */
export function istInputToIso(value: string): string | null {
  return value ? new Date(`${value}:00+05:30`).toISOString() : null;
}

export function formatIst(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) + " IST";
}

export function inr(value: string | number): string {
  return "₹" + Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Award is offered once vendors can no longer change quotes (the API checks again). */
export function canAward(rfq: { status: string; dueAt: string }, now = Date.now()): boolean {
  return rfq.status === "closed" || (rfq.status === "sent" && now >= new Date(rfq.dueAt).getTime());
}
