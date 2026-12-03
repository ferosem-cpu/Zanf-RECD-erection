import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, ACTORS, fakeUsers, replace, serveRouter, type ActorName } from "./_fakePrisma";

// Slice 0: what the existing site, lookup, work-order and complaint reads show to external accounts.

const secretUser = { id: "u9", name: "Site Person", email: "secret@example.test", phone: "9000000000", passwordHash: "HASH" };
const customer = { id: "c1", name: "TEST Customer", gstin: "GSTINSECRET", address: "CUSTOMER-ADDRESS", openingBalance: "5", contacts: [secretUser] };
const order = { id: "o1", orderNumber: "ORD-1", value: "999999", customerId: "c1", customerPoNumber: "PO-SECRET", customerNotes: "NOTE-SECRET", quantity: 1, productId: "p1", product: { id: "p1", model: "M" }, lineItems: [], customer };
const site = {
  id: "s1", vendorId: "vA", orderId: "o1", order, assignedEngineer: secretUser, vendor: { id: "vA", name: "TEST Vendor Alpha" },
  currentStage: { id: "st1", name: "Stage" }, stageEvents: [{ id: "e1", createdBy: secretUser }], photos: [{ id: "ph1", uploadedBy: secretUser }],
  pendingActions: [{ id: "pa1", description: "PENDING-SECRET" }], contacts: [{ id: "sc1", name: "Contact", phone: "9111111111" }],
  documentRequirements: [], recdDelivery: null,
};
const LEAKS = ["999999", "PO-SECRET", "NOTE-SECRET", "GSTINSECRET", "CUSTOMER-ADDRESS", "HASH", "secret@example.test", "9000000000", "9111111111", "PENDING-SECRET"];
const assertNoLeak = (text: string, who: string) => LEAKS.forEach((l) => assert.ok(!text.includes(l), `${who} saw ${l}`));
const vendorOf = (a: ActorName) => (a === "anon" ? null : ACTORS[a].vendorId);

function fakeSites(t: any) {
  fakeUsers(t);
  const matches = (where: any) => !where?.vendorId || where.vendorId === site.vendorId;
  replace(t, "site", {
    findMany: async ({ where }: any) => (matches(where) ? [site] : []),
    findUnique: async () => site,
  });
  replace(t, "siteStageEvent", { findMany: async () => [] });
  replace(t, "invoice", { findMany: async () => [] });
}

test("GET /sites and /sites/:id: vendor A gets a narrowed site, vendor B and anonymous get nothing", async (t) => {
  fakeSites(t);
  const { sitesRouter } = await import("../src/routes/sites");
  const call = await serveRouter(t, "/sites", sitesRouter);
  for (const actor of ALL_ACTORS) {
    const list = await call(actor, "GET", "/sites");
    const detail = await call(actor, "GET", "/sites/s1");
    if (actor === "anon") { assert.equal(list.status, 401); assert.equal(detail.status, 401); continue; }
    assert.equal(list.status, 200, actor);
    assert.equal(detail.status, actor === "vendorB" ? 403 : 200, actor);
    if (!vendorOf(actor)) continue;
    assertNoLeak(list.text, actor);
    assertNoLeak(detail.text, actor);
    if (actor === "vendorB") { assert.deepEqual(list.body, []); continue; }
    assert.deepEqual(detail.body.order.customer, { id: "c1", name: "TEST Customer" });
    assert.equal(detail.body.order.value, null);
    assert.deepEqual(detail.body.contacts, []);
    assert.deepEqual(detail.body.pendingActions, []);
    assert.deepEqual(detail.body.assignedEngineer, { id: "u9", name: "Site Person" });
  }
});

test("GET /sites/:id/costs is staff-only", async (t) => {
  fakeSites(t);
  replace(t, "billAllocation", { findMany: async () => [] });
  replace(t, "expense", { findMany: async () => [] });
  replace(t, "purchaseOrder", { findMany: async () => [] });
  const { sitesRouter } = await import("../src/routes/sites");
  const call = await serveRouter(t, "/sites", sitesRouter);
  for (const actor of ALL_ACTORS) {
    const r = await call(actor, "GET", "/sites/s1/costs");
    assert.equal(r.status, actor === "anon" ? 401 : actor === "staff" ? 200 : 403, actor);
  }
});

test("vendors never see or open the customer's purchase-order file", async (t) => {
  fakeSites(t);
  const items = [{ id: "att-po", kind: "po" }, { id: "att-photo", kind: "site_photo" }];
  replace(t, "siteDocumentRequirement", { findMany: async () => [] });
  replace(t, "portalAttachment", {
    findMany: async () => items,
    findUnique: async () => ({ kind: "po", siteId: "s1", storagePath: "x", mimeType: "application/pdf" }),
  });
  const { sitesRouter } = await import("../src/routes/sites");
  const call = await serveRouter(t, "/sites", sitesRouter);
  assert.deepEqual((await call("vendorA", "GET", "/sites/s1/portal-attachments")).body.items.map((i: any) => i.id), ["att-photo"]);
  assert.equal((await call("staff", "GET", "/sites/s1/portal-attachments")).body.items.length, 2);
  for (const actor of ["vendorA", "vendorB", "customer"] as const) {
    assert.equal((await call(actor, "GET", "/sites/portal-attachments/att-po/content")).status, 403, actor);
    assert.equal((await call(actor, "GET", "/sites/s1/portal-attachments")).status, actor === "vendorA" ? 200 : 403, actor);
  }
});

test("GET /meta/sites is scoped to the external caller's own sites", async (t) => {
  fakeUsers(t);
  const wheres: any[] = [];
  replace(t, "site", { findMany: async ({ where }: any) => { wheres.push(where); return []; } });
  const { lookupsRouter } = await import("../src/routes/lookups");
  const call = await serveRouter(t, "/meta", lookupsRouter);
  for (const actor of ALL_ACTORS) await call(actor, "GET", "/meta/sites");
  assert.deepEqual(wheres, [undefined, { vendorId: "vA" }, { vendorId: "vB" }, { order: { customerId: "c1" } }]);
});

test("work orders: non-managers get a narrow customer select on list, detail and update", async (t) => {
  fakeUsers(t);
  const includes: any[] = [];
  const wo = { id: "w1", assignedToId: "vendorA", createdById: "staff", site: {}, startedAt: null };
  replace(t, "workOrder", {
    findMany: async (args: any) => { includes.push(args.include); return []; },
    findUnique: async (args: any) => { if (args.include) includes.push(args.include); return wo; },
    update: async (args: any) => { includes.push(args.include); return wo; },
  });
  const { workOrdersRouter } = await import("../src/routes/workOrders");
  const call = await serveRouter(t, "/work-orders", workOrdersRouter);

  await call("vendorA", "GET", "/work-orders");
  await call("vendorA", "GET", "/work-orders/w1");
  await call("vendorA", "PATCH", "/work-orders/w1", { completionNotes: "done" });
  assert.equal(includes.length, 3);
  for (const inc of includes) {
    const orderSelect = inc.site.include.order.select;
    assert.deepEqual(orderSelect.customer, { select: { id: true, name: true } });
    assert.equal(orderSelect.value, undefined);
  }
  assert.equal((await call("vendorB", "GET", "/work-orders/w1")).status, 403);
  assert.equal((await call("vendorB", "PATCH", "/work-orders/w1", { completionNotes: "x" })).status, 403);
  assert.equal((await call("customer", "GET", "/work-orders")).status, 403);
  assert.equal((await call("anon", "GET", "/work-orders")).status, 401);

  includes.length = 0;
  await call("staff", "GET", "/work-orders");
  assert.deepEqual(includes[0].site, { include: { order: { include: { customer: true } } } });
});

test("complaints: vendor engineers get no customer details on the list or the update response", async (t) => {
  fakeUsers(t);
  const includes: any[] = [];
  const row = { id: "k1", assignedToId: "vendorA", status: "open", customerId: "c1", ticketNumber: "T1", customer };
  replace(t, "complaint", {
    findMany: async (args: any) => { includes.push(args.include); return []; },
    findUnique: async () => row,
    update: async () => row,
  });
  replace(t, "notificationLog", { create: async () => ({}) });
  const { complaintsRouter } = await import("../src/routes/complaints");
  const call = await serveRouter(t, "/complaints", complaintsRouter);

  await call("vendorA", "GET", "/complaints");
  assert.equal(includes[0].site.include.order.select.value, undefined);
  assert.deepEqual(includes[0].site.include.order.select.customer, { select: { id: true, name: true } });

  const patched = await call("vendorA", "PATCH", "/complaints/k1", { status: "in_progress" });
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(patched.body.customer, { id: "c1", name: "TEST Customer" });
  assertNoLeak(patched.text, "vendorA");
  const staff = await call("staff", "PATCH", "/complaints/k1", { status: "in_progress" });
  assert.ok(!staff.text.includes("HASH"), "password hashes never leave the API");
  for (const actor of ["vendorB", "customer", "anon"] as const) {
    assert.equal((await call(actor, "PATCH", "/complaints/k1", { status: "closed" })).status, actor === "anon" ? 401 : 403, actor);
  }
});
