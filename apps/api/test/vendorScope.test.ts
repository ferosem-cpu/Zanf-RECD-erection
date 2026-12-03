import { test } from "node:test";
import assert from "node:assert/strict";
import { fileWhere, jobWhere, quoteWhere, rfqWhere, siteWhere, timelineSiteWhere, vendorScopeOf, VendorScopeError } from "../src/services/vendorScope";

const A = { vendorId: "vA", userId: "u1" };

test("only an account with a vendor gets a scope", () => {
  assert.deepEqual(vendorScopeOf({ userId: "u1", vendorId: "vA" }), A);
  for (const auth of [undefined, { userId: "staff" }, { userId: "eng", vendorId: null }, { userId: "c", customerId: "c1" }, { userId: "x", vendorId: "vA", customerId: "c1" }]) {
    assert.throws(() => vendorScopeOf(auth), VendorScopeError);
  }
});

test("jobs: own vendor, never drafts", () => {
  assert.deepEqual(jobWhere(A), { vendorId: "vA", status: { not: "draft" } });
});

test("sites: assigned to the vendor; the timeline also covers sites with a visible job", () => {
  assert.deepEqual(siteWhere(A), { vendorId: "vA" });
  assert.deepEqual(timelineSiteWhere(A), { OR: [{ vendorId: "vA" }, { workOrders: { some: { vendorId: "vA", status: { not: "draft" } } } }] });
});

test("RFQs: invited and actually sent; quotes: own only; files: own, or staff documents on a visible RFQ", () => {
  const rfqs = { invites: { some: { vendorId: "vA" } }, sentAt: { not: null }, status: { in: ["sent", "closed", "awarded", "cancelled"] } };
  assert.deepEqual(rfqWhere(A), rfqs);
  assert.deepEqual(quoteWhere(A), { vendorId: "vA" });
  assert.deepEqual(fileWhere(A), { OR: [{ vendorId: "vA" }, { vendorId: null, kind: "rfq_doc", rfq: rfqs }] });
});
