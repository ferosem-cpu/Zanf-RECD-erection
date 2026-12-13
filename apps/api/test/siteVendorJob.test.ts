import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureSiteVendorJob, newWorkOrderNumber, siteIsOpen, siteJobTitle } from "../src/services/siteVendorJob";
import { table } from "./_vendorWorld";

function db(jobs: any[] = [], users: any[] = []) {
  return { workOrder: table(jobs), workOrderEvent: table([]), user: table(users) };
}

const site = (extra: Record<string, unknown> = {}) => ({
  id: "s1", companyName: "TEST Co", address: "TEST address", vendorId: "vA", assignedEngineerId: null, archivedAt: null,
  currentStage: { key: "order_received" }, ...extra,
});

test("number keeps the POST /work-orders format", () => {
  assert.match(newWorkOrderNumber(new Date("2026-12-13T00:00:00Z"), () => 0.5), /^WO-2026-55000$/);
  assert.match(newWorkOrderNumber(), /^WO-\d{4}-\d{5}$/);
});

test("open = not archived and not Commissioned / Customer sign-off", () => {
  assert.equal(siteIsOpen(site()), true);
  assert.equal(siteIsOpen(site({ currentStage: { key: "commissioning" } })), true);
  assert.equal(siteIsOpen(site({ currentStage: { key: "commissioned" } })), false);
  assert.equal(siteIsOpen(site({ currentStage: { key: "customer_signoff" } })), false);
  assert.equal(siteIsOpen(site({ archivedAt: new Date() })), false);
  assert.equal(siteJobTitle({ companyName: "", address: "Mangalore" }), "Installation of RECD - Mangalore");
});

test("creates an assigned installation job with its first status event", async () => {
  const d = db();
  const job = await ensureSiteVendorJob(d, { site: site(), vendorId: "vA", createdById: "staff1" });
  assert.ok(job);
  const row = d.workOrder.rows[0];
  assert.equal(row.vendorId, "vA");
  assert.equal(row.siteId, "s1");
  assert.equal(row.status, "assigned");
  assert.equal(row.taskType, "installation");
  assert.equal(row.title, "Installation of RECD - TEST Co");
  assert.equal(row.createdById, "staff1");
  assert.equal(row.assignedToId, null);
  assert.deepEqual(d.workOrderEvent.rows.map((e: any) => [e.workOrderId, e.kind, e.toStatus, e.actorUserId]), [[row.id, "status", "assigned", "staff1"]]);
});

test("no second job when the vendor already has a live one; a cancelled one does not count", async () => {
  const live = db([{ id: "w0", siteId: "s1", vendorId: "vA", status: "completed" }]);
  assert.equal(await ensureSiteVendorJob(live, { site: site(), vendorId: "vA", createdById: "staff1" }), null);
  assert.equal(live.workOrder.rows.length, 1);
  const cancelled = db([{ id: "w0", siteId: "s1", vendorId: "vA", status: "cancelled" }]);
  assert.ok(await ensureSiteVendorJob(cancelled, { site: site(), vendorId: "vA", createdById: "staff1" }));
  const otherVendor = db([{ id: "w0", siteId: "s1", vendorId: "vB", status: "assigned" }]);
  assert.ok(await ensureSiteVendorJob(otherVendor, { site: site(), vendorId: "vA", createdById: "staff1" }));
});

test("no job on a finished or archived site, or for a vendor the site is not given to", async () => {
  for (const s of [site({ currentStage: { key: "commissioned" } }), site({ archivedAt: new Date() }), site({ vendorId: "vB" })]) {
    const d = db();
    assert.equal(await ensureSiteVendorJob(d, { site: s, vendorId: "vA", createdById: "staff1" }), null);
    assert.equal(d.workOrder.rows.length, 0);
  }
});

test("the site's engineer follows onto the job only when that person works for the vendor", async () => {
  const users = [{ id: "engA", vendorId: "vA" }, { id: "engInternal", vendorId: null }];
  const mine = db([], users);
  await ensureSiteVendorJob(mine, { site: site({ assignedEngineerId: "engA" }), vendorId: "vA", createdById: "staff1" });
  assert.equal(mine.workOrder.rows[0].assignedToId, "engA");
  const internal = db([], users);
  await ensureSiteVendorJob(internal, { site: site({ assignedEngineerId: "engInternal" }), vendorId: "vA", createdById: "staff1" });
  assert.equal(internal.workOrder.rows[0].assignedToId, null);
});
