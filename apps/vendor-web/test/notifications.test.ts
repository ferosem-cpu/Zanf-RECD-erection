import { test } from "node:test";
import assert from "node:assert/strict";
import { describe } from "../src/lib/notifications";

test("known notices use only their listed fields", () => {
  const n = describe({ templateKey: "vendor_rfq_result", payload: { rfqNumber: "RFQ/2026-27/0001", result: "not_awarded", amount: 999 } });
  assert.equal(n.text, "Request for quote RFQ/2026-27/0001: not awarded");
  assert.ok(!n.text.includes("999"));
});

test("an older site notice never shows the customer's name; unknown keys show nothing of the payload", () => {
  const site = describe({ templateKey: "vendor_assigned_site", payload: { customerName: "SECRET-CUSTOMER", orderNumber: "X", address: "A" } });
  assert.ok(!site.text.includes("SECRET-CUSTOMER"));
  assert.deepEqual(describe({ templateKey: "something_else", payload: { customerName: "SECRET-CUSTOMER" } }), { text: "Update", href: null });
  assert.equal(describe({ templateKey: "vendor_job_updated", payload: null }).href, "/jobs");
});
