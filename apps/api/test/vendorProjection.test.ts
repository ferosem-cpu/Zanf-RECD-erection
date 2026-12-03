import { test } from "node:test";
import assert from "node:assert/strict";
import { findVendorForbiddenKeys, vendorSafe } from "../src/lib/vendorProjection";

const SAFE = {
  items: [{ companyName: "TEST Co", amount: "10.00", total: "11.80", gstPercent: "18", generatedAt: new Date(), operatedBy: "x", sha: "1", status: "open" }],
};
const LEAKY: Record<string, unknown> = {
  value: 1, price: 1, rate: 1, pan: "x", email: "x", phone: "x", contacts: [], customer: {}, customerId: "c", createdBy: {}, recordedBy: {},
  vendorId: "vB", invites: [], quotes: [], awardAmount: 1, rejectedReason: "x", gstin: "x", supplierGstin: "x", passwordHash: "x",
  attachmentUrl: "x", extractionRaw: {}, contactPhone: "x", contactEmail: "x", storagePath: "x",
};

test("vendor-facing keys pass, including ones that merely contain a short forbidden word", () => {
  assert.deepEqual(findVendorForbiddenKeys(SAFE), []);
  assert.equal(vendorSafe(SAFE, { strict: true }), SAFE);
});

test("every forbidden key is found at any depth, throws when strict and is removed otherwise", (t) => {
  for (const key of Object.keys(LEAKY)) {
    const body = { a: [{ b: { [key]: LEAKY[key], keep: 1 } }] };
    assert.deepEqual(findVendorForbiddenKeys(body), ["$.a[0].b." + key], key);
    assert.throws(() => vendorSafe(body, { strict: true }), /forbidden keys/, key);
    t.mock.method(console, "error", () => {});
    assert.deepEqual(vendorSafe(body), { a: [{ b: { keep: 1 } }] }, key);
  }
});

test("a route may allow one exact path (the caller's own e-mail)", () => {
  const body = { user: { email: "me@example.test" }, other: { email: "them@example.test" } };
  assert.deepEqual(findVendorForbiddenKeys(body, new Set(["$.user.email"])), ["$.other.email"]);
});
