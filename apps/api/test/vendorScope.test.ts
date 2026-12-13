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

const OPEN_SITE = { archivedAt: null, currentStage: { key: { notIn: ["commissioned", "customer_signoff"] } } };

test("jobs: own vendor, never drafts, never on a finished or archived site", () => {
  assert.deepEqual(jobWhere(A), { vendorId: "vA", status: { not: "draft" }, site: OPEN_SITE });
});

test("sites: assigned to the vendor and still open; the timeline also covers sites with a visible job", () => {
  assert.deepEqual(siteWhere(A), { vendorId: "vA", ...OPEN_SITE });
  assert.deepEqual(timelineSiteWhere(A), { OR: [{ vendorId: "vA", ...OPEN_SITE }, { workOrders: { some: { vendorId: "vA", status: { not: "draft" }, site: OPEN_SITE } } }] });
});

test("RFQs: invited and actually sent; quotes: own only; files: own, or staff documents on a visible RFQ", () => {
  const rfqs = { invites: { some: { vendorId: "vA" } }, sentAt: { not: null }, status: { in: ["sent", "closed", "awarded", "cancelled"] } };
  assert.deepEqual(rfqWhere(A), rfqs);
  assert.deepEqual(quoteWhere(A), { vendorId: "vA" });
  assert.deepEqual(fileWhere(A), { OR: [{ vendorId: "vA" }, { vendorId: null, kind: "rfq_doc", rfq: rfqs }] });
});
