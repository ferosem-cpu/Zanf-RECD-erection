import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, fakeUsers, replace, serveRouter } from "./_fakePrisma";

// Slice 0: supplier bills, vendor payments and the "create supplier from vendor" shortcut are staff-only.
// vendor A/B hold record_vendor_invoice in production; the deny must win over the permission.

const BILL_ROUTES: [string, string][] = [
  ["GET", "/bills"],
  ["POST", "/bills"],
  ["POST", "/bills/extract"],
  ["GET", "/bills/payments"],
  ["GET", "/bills/payments/pm1"],
  ["GET", "/bills/b1"],
  ["PATCH", "/bills/b1"],
  ["POST", "/bills/b1/approve"],
];

test("every /bills route refuses vendor, customer and anonymous callers", async (t) => {
  fakeUsers(t);
  let reads = 0;
  replace(t, "bill", { findMany: async () => { reads++; return []; }, findUnique: async () => { reads++; return null; } });
  replace(t, "paymentMade", { findMany: async () => { reads++; return []; }, findUnique: async () => { reads++; return null; } });
  const { billsRouter } = await import("../src/routes/bills");
  const call = await serveRouter(t, "/bills", billsRouter);
  for (const [method, path] of BILL_ROUTES) {
    for (const actor of ALL_ACTORS.filter((a) => a !== "staff")) {
      const r = await call(actor, method, path, method === "GET" ? undefined : {});
      assert.equal(r.status, actor === "anon" ? 401 : 403, `${actor} ${method} ${path}`);
    }
  }
  assert.equal(reads, 0, "no bill data was read for an external caller");
  assert.equal((await call("staff", "GET", "/bills")).status, 200);
});

test("only staff may create a supplier row from a vendor", async (t) => {
  fakeUsers(t);
  let reads = 0;
  replace(t, "vendor", { findUnique: async () => { reads++; return { id: "vB", name: "TEST Vendor Beta" }; } });
  replace(t, "supplier", { findUnique: async () => ({ id: "s1", vendorId: "vB" }) });
  const { purchaseOrdersRouter } = await import("../src/routes/purchase-orders");
  const call = await serveRouter(t, "/purchase-orders", purchaseOrdersRouter);
  for (const actor of ALL_ACTORS) {
    const r = await call(actor, "POST", "/purchase-orders/suppliers/from-vendor", { vendorId: "vB" });
    const want = actor === "anon" ? 401 : actor === "staff" ? 200 : 403;
    assert.equal(r.status, want, actor);
  }
  assert.equal(reads, 1);
});
