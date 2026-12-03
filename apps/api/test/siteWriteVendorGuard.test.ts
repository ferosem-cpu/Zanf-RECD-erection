import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, fakeUsers, replace, serveRouter } from "./_fakePrisma";

// Slice 0: a vendor may write only on its own vendor's sites. Site "s1" belongs to vendor A.

const REQ = "documentrequirement-type-1";
const ROUTES: { method: string; path: string; body?: unknown; ok: number }[] = [
  { method: "POST", path: "/sites/s1/contacts", body: { name: "Test Contact" }, ok: 201 },
  { method: "PATCH", path: "/sites/s1/contacts/ct1", body: { name: "Renamed" }, ok: 200 },
  { method: "DELETE", path: "/sites/s1/contacts/ct1", ok: 204 },
  { method: "PUT", path: "/sites/s1/document-requirements", body: { requirements: [{ requirementTypeId: REQ, required: true }] }, ok: 200 },
  { method: "PUT", path: "/sites/s1/recd-delivery", body: { deliveryStatus: "pending" }, ok: 200 },
];

function fake(t: any) {
  fakeUsers(t);
  const writes: string[] = [];
  const write = (name: string) => async () => { writes.push(name); return { id: "x" }; };
  replace(t, "site", { findUnique: async () => ({ id: "s1", vendorId: "vA", order: { customer: { name: "TEST" } } }) });
  replace(t, "siteContact", {
    findUnique: async () => ({ id: "ct1", siteId: "s1" }),
    create: write("create"), update: write("update"), delete: write("delete"),
  });
  replace(t, "siteDocumentRequirement", { upsert: write("docs"), findMany: async () => [] });
  replace(t, "recdDelivery", { upsert: write("recd") });
  replace(t, "$transaction", async (ops: Promise<unknown>[]) => Promise.all(ops));
  return writes;
}

test("site write routes: staff and the owning vendor only", async (t) => {
  const writes = fake(t);
  const { sitesRouter } = await import("../src/routes/sites");
  const call = await serveRouter(t, "/sites", sitesRouter);
  for (const route of ROUTES) {
    for (const actor of ALL_ACTORS) {
      const before = writes.length;
      const r = await call(actor, route.method, route.path, route.body);
      const allowed = actor === "staff" || actor === "vendorA";
      const want = allowed ? route.ok : actor === "anon" ? 401 : 403;
      assert.equal(r.status, want, `${actor} ${route.method} ${route.path}: ${r.text}`);
      if (!allowed) assert.equal(writes.length, before, `${actor} wrote via ${route.path}`);
    }
  }
});

test("another vendor cannot create Drive folders for a site", async (t) => {
  fake(t);
  const { sitesRouter } = await import("../src/routes/sites");
  const call = await serveRouter(t, "/sites", sitesRouter);
  for (const actor of ["vendorB", "customer", "anon"] as const) {
    assert.equal((await call(actor, "POST", "/sites/s1/drive-folders")).status, actor === "anon" ? 401 : 403, actor);
  }
});
