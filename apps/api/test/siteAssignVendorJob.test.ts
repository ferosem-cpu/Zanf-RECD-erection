import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeUsers, replace, serveRouter } from "./_fakePrisma";
import { providersByChannel } from "../src/services/notifications/providers";

// POST /sites/:id/assign-vendor gives a newly assigned vendor the site's job, in the same transaction.

function fake(t: any, w: { siteVendor: string | null; stage?: string; archivedAt?: Date | null; jobs?: any[] }) {
  const site: any = {
    id: "s1", vendorId: w.siteVendor, companyName: "TEST Co", address: "TEST address", assignedEngineerId: null,
    archivedAt: w.archivedAt ?? null, currentStage: { key: w.stage ?? "order_received" },
    order: { orderNumber: "ORD-1", customer: { name: "TEST Customer" } },
  };
  const log = { jobs: [...(w.jobs ?? [])] as any[], events: [] as any[], notices: [] as any[], site };
  const members: Record<string, { id: string }[]> = { vA: [{ id: "vendorA" }], vB: [{ id: "vendorB" }] };
  fakeUsers(t);
  const { findUnique } = (require("../src/lib/prisma").prisma.user) as any;
  replace(t, "user", { findUnique, findMany: async ({ where }: any) => members[where.vendorId] ?? [] });
  replace(t, "vendor", {
    findUnique: async ({ where }: any) => ({ vA: { id: "vA", status: "approved" }, vB: { id: "vB", status: "approved" } } as any)[where.id] ?? null,
  });
  replace(t, "site", {
    findUnique: async () => ({ ...site }),
    update: async ({ data }: any) => { Object.assign(site, data); return { ...site }; },
  });
  replace(t, "workOrder", {
    findFirst: async ({ where }: any) => log.jobs.find((j) => j.siteId === where.siteId && j.vendorId === where.vendorId && j.status !== where.status.not) ?? null,
    create: async ({ data }: any) => { const j = { id: "w" + (log.jobs.length + 1), ...data, site: { ...site } }; log.jobs.push(j); return j; },
    findUnique: async () => null,
  });
  replace(t, "workOrderEvent", { create: async ({ data }: any) => { log.events.push(data); return data; } });
  replace(t, "notificationLog", {
    create: async ({ data }: any) => {
      if (data.channel === "in_app") log.notices.push([data.recipientId, data.templateKey]);
      return data;
    },
  });
  replace(t, "$transaction", async (fn: any) => fn(require("../src/lib/prisma").prisma));
  const original = providersByChannel.email.send;
  providersByChannel.email.send = async () => true;
  t.after(() => { providersByChannel.email.send = original; });
  return log;
}

async function api(t: any) {
  const { sitesRouter } = await import("../src/routes/sites");
  return serveRouter(t, "/sites", sitesRouter);
}

test("a newly given vendor gets an assigned job and the job notice instead of the site notice", async (t) => {
  const log = fake(t, { siteVendor: null });
  const call = await api(t);
  const r = await call("staff", "POST", "/sites/s1/assign-vendor", { vendorId: "vA" });
  assert.equal(r.status, 200, r.text);
  assert.equal(log.jobs.length, 1);
  assert.equal(log.jobs[0].vendorId, "vA");
  assert.equal(log.jobs[0].status, "assigned");
  assert.equal(log.jobs[0].createdById, "staff");
  assert.deepEqual(log.events.map((e) => [e.kind, e.toStatus]), [["status", "assigned"]]);
  assert.deepEqual(log.notices, [["vendorA", "vendor_job_assigned"]]);
});

test("moving the site to another vendor gives that vendor a job too", async (t) => {
  const log = fake(t, { siteVendor: "vA", jobs: [{ id: "w0", siteId: "s1", vendorId: "vA", status: "assigned" }] });
  const call = await api(t);
  assert.equal((await call("staff", "POST", "/sites/s1/assign-vendor", { vendorId: "vB" })).status, 200);
  assert.deepEqual(log.jobs.map((j) => j.vendorId), ["vA", "vB"]);
  assert.deepEqual(log.notices, [["vendorB", "vendor_job_assigned"]]);
});

test("no job on a re-save, a clear, a finished or archived site, or when the vendor already has one", async (t) => {
  for (const [w, body, notices] of [
    [{ siteVendor: "vA" }, { vendorId: "vA" }, []],
    [{ siteVendor: "vA" }, { vendorId: null }, []],
    [{ siteVendor: null, stage: "commissioned" }, { vendorId: "vA" }, [["vendorA", "vendor_assigned_site"]]],
    [{ siteVendor: null, stage: "customer_signoff" }, { vendorId: "vA" }, [["vendorA", "vendor_assigned_site"]]],
    [{ siteVendor: null, archivedAt: new Date() }, { vendorId: "vA" }, [["vendorA", "vendor_assigned_site"]]],
    [{ siteVendor: null, jobs: [{ id: "w0", siteId: "s1", vendorId: "vA", status: "in_progress" }] }, { vendorId: "vA" }, [["vendorA", "vendor_assigned_site"]]],
  ] as [any, any, any][]) {
    await t.test(JSON.stringify([w, body]), async (st: any) => {
      const log = fake(st, w);
      const call = await api(st);
      const r = await call("staff", "POST", "/sites/s1/assign-vendor", body);
      assert.equal(r.status, 200, r.text);
      assert.equal(log.jobs.length, (w.jobs ?? []).length);
      assert.deepEqual(log.notices, notices);
    });
  }
});

test("only vendor managers may assign", async (t) => {
  const log = fake(t, { siteVendor: null });
  const call = await api(t);
  for (const actor of ["vendorA", "customer", "staffNoKeys"] as const) {
    assert.equal((await call(actor, "POST", "/sites/s1/assign-vendor", { vendorId: "vA" })).status, 403, actor);
  }
  assert.equal(log.jobs.length, 0);
});
