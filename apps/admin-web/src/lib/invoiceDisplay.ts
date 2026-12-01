import { INVOICE_STATUS_LABEL } from "./finance";

/** A converted proforma is settled through its tax invoice (API: services/proformaView.ts). */
export interface SettledVia {
  id: string;
  invoiceNumber: string;
  status: string;
}

/** Status pill for an invoice row/page: a converted PI shows "Converted · Paid" (the tax invoice's
 *  status) instead of its own frozen "Issued". */
export function invoiceStatusDisplay(inv: { status: string; settledVia?: SettledVia | null }): { pill: string; label: string } {
  if (inv.settledVia) {
    const s = inv.settledVia.status;
    return { pill: s === "paid" ? "converted" : s, label: `Converted · ${INVOICE_STATUS_LABEL[s] ?? s}` };
  }
  return { pill: inv.status, label: INVOICE_STATUS_LABEL[inv.status] ?? inv.status };
}

export interface OrderOption {
  id: string;
  orderNumber: string;
  customerId: string;
  site?: { companyName?: string | null; address?: string | null } | null;
}

/** Orders a given invoice can be linked to: same customer, newest first, labelled with the site. */
export function orderOptionsFor(orders: OrderOption[], customerId: string): { id: string; label: string }[] {
  return orders
    .filter((o) => o.customerId === customerId)
    .map((o) => {
      const site = o.site?.companyName?.trim();
      return { id: o.id, label: site ? `${o.orderNumber} · ${site}` : o.orderNumber };
    });
}
