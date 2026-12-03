import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, fakeUsers, serveRouter } from "./_fakePrisma";
import { fakeStorage, SECRETS, table, withTransaction, rfqWorld } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { authenticate } from "../src/middleware/auth";
import { billWhere, paymentWhere } from "../src/services/vendorScope";

const pay = (amount: string, tdsAmount: string | null = null) => ({ amount, tdsAmount });

function bill(id: string, vendorId: string, status: string, total: string, payments: ReturnType<typeof pay>[] = []) {
  return {
    id, billNumber: "INV-" + id, status, total, payments, billDate: new Date("2026-11-01"), dueDate: new Date("2026-12-01"),
    supplier: { vendorId, gstin: "SECRET-GSTIN" }, attachmentUrl: "SECRET-ATTACHMENT", extractionRaw: { x: "SECRET-ATTACHMENT" },
    rejectedReason: "SECRET-REJECTED", notes: "SECRET-REJECTED",
  };
}

async function setup(t: any) {
  fakeUsers(t);
  const db = withTransaction(rfqWorld()) as any;
  db.bill = table([
    bill("uploaded", "vA", "uploaded", "100"),
    bill("verified", "vA", "verified", "200"),
    bill("approved", "vA", "approved", "300"),
    bill("partial", "vA", "partially_paid", "1000", [pay("400", "20"), pay("80")]),
    bill("paid", "vA", "paid", "500", [pay("490", "10")]),
    bill("rejected", "vA", "rejected", "600"),
    bill("cancelled", "vA", "cancelled", "700"),
    bill("deleted", "vA", "deleted", "800"),
    bill("other", "vB", "approved", "999999"),
  ]);
  db.paymentMade = table([
    { id: "p1", paidDate: new Date(), amount: "400", tdsAmount: "20", method: "bank_transfer", reference: "UTR1", notes: "SECRET-REJECTED", supplier: { vendorId: "vA" }, bill: { billNumber: "INV-partial" } },
    { id: "p2", paidDate: new Date(), amount: "50", tdsAmount: null, method: "upi", reference: null, supplier: { vendorId: "vA" }, bill: null },
    { id: "pB", paidDate: new Date(), amount: "999999", tdsAmount: null, method: "cash", reference: "SECRET-OTHER-VENDOR", supplier: { vendorId: "vB" }, bill: null },
  ]);
  const call = await serveRouter(t, "/vendor", createVendorPortalRouter({ authenticate, db, storage: fakeStorage(), notify: async () => {}, strict: true }));
  return { call };
}

test("filters: the vendor's own supplier only, never deleted bills", () => {
  assert.deepEqual(billWhere({ vendorId: "vA", userId: "u" }), { supplier: { vendorId: "vA" }, status: { not: "deleted" } });
  assert.deepEqual(paymentWhere({ vendorId: "vA", userId: "u" }), { supplier: { vendorId: "vA" } });
});

test("matrix: bills and payments are for the vendor itself only", async (t) => {
  const { call } = await setup(t);
  for (const path of ["/vendor/bills", "/vendor/payments"]) {
    for (const actor of [...ALL_ACTORS, "staffNoKeys", "internalEngineer", "vendorArchived"] as const) {
      const r = await call(actor, "GET", path);
      const want = actor === "vendorA" || actor === "vendorB" ? 200 : actor === "anon" || actor === "vendorArchived" ? 401 : 403;
      assert.equal(r.status, want, `${actor} ${path}`);
      SECRETS.forEach((s) => { if (!(actor === "vendorB" && s === "SECRET-OTHER-VENDOR")) assert.ok(!r.text.includes(s), `${actor} saw ${s}`); });
      assert.equal(r.text.includes("999999"), actor === "vendorB", `${actor} ${path}`);
    }
  }
});

test("each bill status: what is shown as settled and due (TDS counted once)", async (t) => {
  const { call } = await setup(t);
  const r = await call("vendorA", "GET", "/vendor/bills");
  assert.deepEqual(r.body.bills.map((b: any) => [b.id, b.statusLabel, b.settled, b.outstanding]), [
    ["uploaded", "Under review", null, null],
    ["verified", "Payable", "0.00", "200.00"],
    ["approved", "Payable", "0.00", "300.00"],
    ["partial", "Partly paid", "500.00", "500.00"],
    ["paid", "Paid", "500.00", null],
    ["rejected", "Rejected", null, null],
    ["cancelled", "Cancelled", null, null],
  ]);
  assert.deepEqual(r.body.outstanding, { count: 3, amount: "1000.00" });
  assert.deepEqual((await call("vendorA", "GET", "/vendor/dashboard")).body.billsOutstanding, { count: 3, amount: "1000.00" });
});

test("payments list includes advances and shows TDS beside cash", async (t) => {
  const { call } = await setup(t);
  const r = await call("vendorA", "GET", "/vendor/payments");
  assert.deepEqual(r.body.payments.map((p: any) => [p.id, p.amount, p.tdsAmount, p.billNumber]), [["p1", "400.00", "20.00", "INV-partial"], ["p2", "50.00", "0.00", null]]);
});
