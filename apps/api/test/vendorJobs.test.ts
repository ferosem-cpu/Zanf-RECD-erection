import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, fakeUsers, replace, serveRouter } from "./_fakePrisma";
import { providersByChannel } from "../src/services/notifications/providers";
import { renderEmail } from "../src/services/notifications/emailTemplates";

const SITE = (vendorId: string | null) => ({ id: "s1", vendorId, companyName: "TEST Site", address: "TEST address" });

interface World {
  siteVendor: string | null;
  job?: Record<string, any>;
}

function fake(t: any, w: World) {
  const log = { jobs: [] as any[], events: [] as any[], notices: [] as { recipientId: string; templateKey: string; data: any }[], wheres: [] as any[] };
  const site = { vendorId: w.siteVendor };
  const members: Record<string, { id: string }[]> = { vA: [{ id: "vendorA" }], vB: [{ id: "vendorB" }] };
  fakeUsers(t, {
    findMany: async ({ where }: any) => members[where.vendorId] ?? [],
  });
  // The assignee lookup shares the user delegate with authenticate: answer it from the select shape.
  const { findUnique } = (require("../src/lib/prisma").prisma.user) as any;
  replace(t, "user", {
    findMany: async ({ where }: any) => members[where.vendorId] ?? [],
    findUnique: async (args: any) => (args.select ? { vendorId: args.where.id === "eng-a" ? "vA" : null } : findUnique(args)),
  });
  replace(t, "vendor", {
    findUnique: async ({ where }: any) =>
      ({ vA: { name: "TEST Vendor Alpha", status: "approved" }, vB: { name: "TEST Vendor Beta", status: "approved" }, vP: { name: "P", status: "pending" } } as any)[where.id] ?? null,
  });
  replace(t, "site", {
    findUnique: async () => ({ ...SITE(site.vendorId) }),
    updateMany: async ({ where, data }: any) => {
      if (site.vendorId !== where.vendorId) return { count: 0 };
      site.vendorId = data.vendorId;
      return { count: 1 };
    },
  });
  replace(t, "workOrder", {
    findMany: async ({ where }: any) => { log.wheres.push(where); return w.job ? [w.job] : []; },
    findUnique: async () => w.job ?? null,
    create: async ({ data }: any) => { const j = { id: "w1", ...data, site: SITE(site.vendorId) }; log.jobs.push(j); return j; },
    update: async ({ data }: any) => { const j = { ...w.job, ...data }; log.jobs.push(j); return j; },
  });
  replace(t, "workOrderEvent", { create: async ({ data }: any) => { log.events.push(data); return data; }, findMany: async () => log.events });
  replace(t, "notificationLog", {
    create: async ({ data }: any) => {
      if (data.channel === "in_app") log.notices.push({ recipientId: data.recipientId, templateKey: data.templateKey, data: data.payload });
      return data;
    },
  });
  replace(t, "$transaction", async (fn: any) => fn(require("../src/lib/prisma").prisma));
  const original = providersByChannel.email.send;
  providersByChannel.email.send = async () => true;
  t.after(() => { providersByChannel.email.send = original; });
  return { ...log, site };
}

async function api(t: any) {
  const { workOrdersRouter } = await import("../src/routes/workOrders");
  return serveRouter(t, "/work-orders", workOrdersRouter);
}

const JOB = { siteId: "s1", taskType: "installation", title: "Install", vendorId: "vA", dueDate: "2026-12-20T00:00:00.000Z" };

test("a vendor job on an unassigned site starts assigned, claims the site and sends one notice", async (t) => {
  const log = fake(t, { siteVendor: null });
  const call = await api(t);
  const r = await call("staff", "POST", "/work-orders", JOB);
  assert.equal(r.status, 201, r.text);
  assert.equal(log.jobs[0].status, "assigned");
  assert.equal(log.site.vendorId, "vA");
  assert.deepEqual(log.events.map((e) => [e.kind, e.toStatus]), [["status", "assigned"]]);
  assert.deepEqual(log.notices.map((n) => [n.recipientId, n.templateKey]), [["vendorA", "vendor_job_assigned"]]);
  assert.deepEqual(Object.keys(log.notices[0].data).sort(), ["dueDate", "siteName", "title", "workOrderNumber"]);
});

test("job-site rule: same vendor is fine, another vendor is 409, unapproved or unknown vendor is 400", async (t) => {
  const log = fake(t, { siteVendor: "vA" });
  const call = await api(t);
  assert.equal((await call("staff", "POST", "/work-orders", JOB)).status, 201);
  const other = await call("staff", "POST", "/work-orders", { ...JOB, vendorId: "vB" });
  assert.equal(other.status, 409);
  assert.match(other.body.error, /TEST Vendor Alpha; reassign first/);
  assert.equal((await call("staff", "POST", "/work-orders", { ...JOB, vendorId: "vP" })).status, 400);
  assert.equal((await call("staff", "POST", "/work-orders", { ...JOB, vendorId: "nope" })).status, 400);
  assert.equal((await call("staff", "POST", "/work-orders", { ...JOB, assignedToId: "eng-staff" })).status, 400, "assignee outside the vendor");
  assert.equal((await call("staff", "POST", "/work-orders", { ...JOB, assignedToId: "eng-a" })).status, 201);
  assert.equal(log.jobs.length, 2);
});

test("only work-order managers may create vendor jobs, set vendor fields or read the staff timeline", async (t) => {
  const log = fake(t, { siteVendor: "vA", job: { id: "w1", assignedToId: "vendorA", vendorId: "vA", status: "assigned", createdById: "staff" } });
  const call = await api(t);
  for (const actor of ALL_ACTORS.filter((a) => a !== "staff")) {
    const deny = actor === "anon" ? 401 : 403;
    assert.equal((await call(actor, "POST", "/work-orders", JOB)).status, deny, actor);
    assert.equal((await call(actor, "GET", "/work-orders/w1/events")).status, deny, actor);
    assert.equal((await call(actor, "GET", "/work-orders/vendors")).status, deny, actor);
    for (const body of [{ vendorId: "vB" }, { dueDate: null }, { vendorNotes: "x" }]) {
      assert.equal((await call(actor, "PATCH", "/work-orders/w1", body)).status, deny, `${actor} ${JSON.stringify(body)}`);
    }
  }
  assert.equal(log.jobs.length, 0);
  assert.equal((await call("staff", "GET", "/work-orders/w1/events")).status, 200);
});

test("vendor fields are returned to managers only; vendor B never reaches vendor A's job", async (t) => {
  const log = fake(t, {
    siteVendor: "vA",
    job: { id: "w1", assignedToId: "vendorA", vendorId: "vA", status: "assigned", createdById: "staff", vendorNotes: "NOTE", dueDate: "2026-12-20", rfqId: "r1" },
  });
  const call = await api(t);
  const mine = await call("vendorA", "GET", "/work-orders/w1");
  assert.equal(mine.status, 200);
  for (const key of ["vendorId", "vendorNotes", "dueDate", "rfqId"]) assert.ok(!(key in mine.body), key);
  assert.equal((await call("staff", "GET", "/work-orders/w1")).body.vendorNotes, "NOTE");
  assert.equal((await call("vendorB", "GET", "/work-orders/w1")).status, 403);

  log.wheres.length = 0;
  await call("staff", "GET", "/work-orders?vendorId=vB");
  await call("vendorA", "GET", "/work-orders?vendorId=vB");
  assert.deepEqual(log.wheres[0], { vendorId: "vB" });
  assert.deepEqual(log.wheres[1], { assignedToId: "vendorA", OR: [{ vendorId: null }, { vendorId: "vA", status: { not: "draft" } }] });
});

test("a stale assignee from another vendor cannot read or update the job", async (t) => {
  fake(t, { siteVendor: "vB", job: { id: "w1", assignedToId: "vendorA", vendorId: "vB", status: "assigned", createdById: "staff" } });
  const call = await api(t);
  assert.equal((await call("vendorA", "GET", "/work-orders/w1")).status, 403);
  assert.equal((await call("vendorA", "PATCH", "/work-orders/w1", { status: "completed" })).status, 403);
});

test("moving a job to another vendor needs the site to be free of the first one", async (t) => {
  const job = { id: "w1", siteId: "s1", vendorId: "vA", status: "assigned", createdById: "staff", assignedToId: "eng-a", workOrderNumber: "WO-1", title: "T" };
  const log = fake(t, { siteVendor: "vA", job });
  const call = await api(t);
  assert.equal((await call("staff", "PATCH", "/work-orders/w1", { vendorId: "vB" })).status, 409);
  log.site.vendorId = "vB"; // staff reassigned the site first
  const moved = await call("staff", "PATCH", "/work-orders/w1", { vendorId: "vB" });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(log.jobs[0].assignedToId, null, "the old vendor's person does not follow");
  assert.deepEqual(log.notices.map((n) => [n.recipientId, n.templateKey]), [["vendorB", "vendor_job_assigned"], ["vendorA", "vendor_job_updated"]]);
});

test("a vendor engineer moving its own job logs an event and tells the creator in-app only", async (t) => {
  const log = fake(t, { siteVendor: "vA", job: { id: "w1", siteId: "s1", vendorId: "vA", status: "assigned", createdById: "staff", assignedToId: "vendorA", workOrderNumber: "WO-1", title: "T" } });
  const call = await api(t);
  const r = await call("vendorA", "PATCH", "/work-orders/w1", { status: "in_progress" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(log.events.map((e) => [e.fromStatus, e.toStatus, e.actorUserId]), [["assigned", "in_progress", "vendorA"]]);
  assert.deepEqual(log.notices.map((n) => [n.recipientId, n.templateKey]), [["staff", "staff_vendor_job_status"]]);
});

test("vendor notice e-mails carry no amounts and show India time", () => {
  const rfq = renderEmail("vendor_rfq_invited", { rfqNumber: "RFQ/2026-27/0001", title: "Ducting", dueAt: "2026-12-10T12:30:00.000Z" });
  assert.match(rfq.text, /10 Dec 2026.*6:00.*IST/);
  const result = renderEmail("vendor_rfq_result", { rfqNumber: "RFQ/2026-27/0001", result: "not_awarded" });
  assert.match(result.text, /not awarded/);
  assert.ok(!result.html.includes("<table"));
});

test("the old work-order route gives a vendor engineer only the allowed status moves", async (t) => {
  const log = fake(t, { siteVendor: "vA", job: { id: "w1", siteId: "s1", vendorId: "vA", status: "assigned", createdById: "staff", assignedToId: "vendorA", workOrderNumber: "WO-1", title: "T" } });
  const call = await api(t);
  for (const status of ["cancelled", "draft", "completed", "whatever"]) {
    assert.equal((await call("vendorA", "PATCH", "/work-orders/w1", { status })).status, 409, status);
  }
  assert.equal(log.jobs.length, 0);
  assert.equal((await call("vendorA", "PATCH", "/work-orders/w1", { completionNotes: "note", status: "assigned" })).status, 200, "unchanged status is fine");
});
