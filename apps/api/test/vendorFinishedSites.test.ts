import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeUsers, serveRouter } from "./_fakePrisma";
import { fakeStorage, jobWorld, withTransaction } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { authenticate } from "../src/middleware/auth";

// A finished site (Commissioned, Customer sign-off) or an archived one drops out of vendor.zanf.org entirely.

async function setup(t: any) {
  fakeUsers(t);
  const world = jobWorld();
  const siteA = world.site.rows.find((s: any) => s.id === "siteA");
  siteA.currentStage = { label: "Commissioning", key: "commissioning" };
  const site = (id: string, extra: Record<string, unknown>) => ({
    id, vendorId: "vA", companyName: id, address: id, addressParts: {}, gpsLat: null, gpsLng: null, workOrders: [] as any[],
    currentStage: { label: "Installing", key: "installing" }, archivedAt: null, ...extra,
  });
  const extraSites = [
    site("siteCommissioned", { currentStage: { label: "Commissioned", key: "commissioned" } }),
    site("siteSignedOff", { currentStage: { label: "Customer sign-off", key: "customer_signoff" } }),
    site("siteArchived", { archivedAt: new Date() }),
  ];
  for (const s of extraSites) {
    const j = { id: "job-" + s.id, vendorId: "vA", siteId: s.id, site: s, status: "assigned", workOrderNumber: "WO-" + s.id, title: "t", taskType: "installation", dueDate: null, scheduledDate: null, createdAt: new Date(), events: [], products: [] };
    s.workOrders.push(j);
    world.site.rows.push(s);
    world.workOrder.rows.push(j);
  }
  const db = withTransaction(world);
  const router = createVendorPortalRouter({ authenticate, db, strict: true, storage: fakeStorage(), notify: async () => {} });
  return serveRouter(t, "/vendor", router);
}

test("job list and dashboard show only jobs on open sites", async (t) => {
  const call = await setup(t);
  const list = await call("vendorA", "GET", "/vendor/jobs");
  assert.equal(list.status, 200);
  const numbers = JSON.parse(list.text).jobs.map((j: any) => j.workOrderNumber);
  assert.deepEqual(numbers, ["WO-jobA"]);
  const dash = await call("vendorA", "GET", "/vendor/dashboard");
  assert.equal(JSON.parse(dash.text).openJobs, 1);
});

for (const siteId of ["siteCommissioned", "siteSignedOff", "siteArchived"]) {
  test(`a job and timeline on ${siteId} answer 404`, async (t) => {
    const call = await setup(t);
    assert.equal((await call("vendorA", "GET", `/vendor/jobs/job-${siteId}`)).status, 404);
    assert.equal((await call("vendorA", "POST", `/vendor/jobs/job-${siteId}/notes`, { note: "x" })).status, 404);
    assert.equal((await call("vendorA", "GET", `/vendor/sites/${siteId}/timeline`)).status, 404);
  });
}

test("a job on an open site is still there in full", async (t) => {
  const call = await setup(t);
  assert.equal((await call("vendorA", "GET", "/vendor/jobs/jobA")).status, 200);
  assert.equal((await call("vendorA", "GET", "/vendor/sites/siteA/timeline")).status, 200);
});
