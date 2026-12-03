/** Request-for-quote rules shared by the staff and vendor routes. The server clock decides every deadline. */
import { RFQ_STATUS } from "@recd/shared";
import { fiscalYearFor } from "./documentNumber";

/** RFQ/2026-27/0001: its own counter per Indian fiscal year. Call inside the creating transaction. */
export async function nextRfqNumber(tx: any, date: Date): Promise<string> {
  const fiscalYear = fiscalYearFor(date);
  const seq = await tx.documentSequence.upsert({
    where: { docType_fiscalYear: { docType: "rfq", fiscalYear } },
    update: { lastNumber: { increment: 1 } },
    create: { docType: "rfq", fiscalYear, lastNumber: 1 },
  });
  return `RFQ/${fiscalYear}/${String(seq.lastNumber).padStart(4, "0")}`;
}

/** Vendors may quote, revise, withdraw or decline only while this is true. */
export function quotingOpen(rfq: { status: string; dueAt: Date | string }, now: Date): boolean {
  return rfq.status === RFQ_STATUS.SENT && now.getTime() < new Date(rfq.dueAt).getTime();
}

/** Award only once vendors can no longer change their quotes. */
export function awardable(rfq: { status: string; dueAt: Date | string }, now: Date): boolean {
  return rfq.status === RFQ_STATUS.CLOSED || (rfq.status === RFQ_STATUS.SENT && !quotingOpen(rfq, now));
}
