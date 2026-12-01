import { test } from "node:test";
import assert from "node:assert/strict";
import { invoiceStatusDisplay, orderOptionsFor } from "../src/lib/invoiceDisplay";

test("converted PI shows the tax invoice's status (Kaynes: PI/0006 -> INV/0007 paid)", () => {
  assert.deepEqual(invoiceStatusDisplay({ status: "issued", settledVia: { id: "i7", invoiceNumber: "INV/2026-27/0007", status: "paid" } }), {
    pill: "converted",
    label: "Converted · Paid",
  });
  assert.equal(invoiceStatusDisplay({ status: "issued", settledVia: { id: "x", invoiceNumber: "INV/1", status: "issued" } }).label, "Converted · Issued");
});

test("other invoices keep their own status", () => {
  assert.deepEqual(invoiceStatusDisplay({ status: "issued" }), { pill: "issued", label: "Issued" });
  assert.deepEqual(invoiceStatusDisplay({ status: "paid", settledVia: null }), { pill: "paid", label: "Paid" });
});

test("order picker lists only the invoice customer's orders, labelled with the site", () => {
  const opts = orderOptionsFor(
    [
      { id: "a", orderNumber: "ORD-2026-6014", customerId: "ethen", site: { companyName: "Kaynes Hotel Pvt Ltd" } },
      { id: "b", orderNumber: "ORD-2026-7675", customerId: "deccan", site: { companyName: "NMPA" } },
      { id: "c", orderNumber: "ORD-2026-6999", customerId: "ethen", site: null },
    ],
    "ethen",
  );
  assert.deepEqual(opts, [
    { id: "a", label: "ORD-2026-6014 · Kaynes Hotel Pvt Ltd" },
    { id: "c", label: "ORD-2026-6999" },
  ]);
});
