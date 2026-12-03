import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeUsers, serveRouter, type ActorName } from "./_fakePrisma";
import { fakeStorage, jobWorld, SECRETS, withTransaction } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { authenticate } from "../src/middleware/auth";

// The isolation matrix: every /vendor/* route x vendor A, vendor B, customer, staff (with and without keys),
// internal engineer, archived vendor and anonymous.

const NON_VENDORS: [ActorName, number][] = [
  ["anon", 401], ["vendorArchived", 401], ["staff", 403], ["staffNoKeys", 403], ["customer", 403], ["internalEngineer", 403],
];

async function setup(t: any) {
  fakeUsers(t);
  const db = withTransaction(jobWorld());
  const notices: any[] = [];
  const router = createVendorPortalRouter({ authenticate, db, strict: true, storage: fakeStorage(), notify: async (n) => { notices.push(n); } });
  const call = await serveRouter(t, "/vendor", router);
  return { db, notices, call };
}

const clean = (text: string, who: string) => SECRETS.forEach((s) => assert.ok(!text.includes(s), `${who} saw ${s}`));

/** [method, path as vendor A would call it, body, status for vendor A, status for vendor B on the same path] */
const ROUTES: [string, string, unknown, number, number][] = [
  ["GET", "/vendor/me", undefined, 200, 200],
  ["GET", "/vendor/dashboard", undefined, 200, 200],
  ["GET", "/vendor/jobs", undefined, 200, 200],
  ["GET", "/vendor/jobs/jobA", undefined, 200, 404],
  ["POST", "/vendor/jobs/jobA/status", { status: "in_progress" }, 200, 404],
  ["POST", "/vendor/jobs/jobA/notes", { note: "hello" }, 201, 404],
  ["GET", "/vendor/sites/siteA/timeline", undefined, 200, 404],
];

for (const [method, path, body, forA, forB] of ROUTES) {
  test(`matrix: ${method} ${path}`, async (t) => {
    const { db, call } = await setup(t);
    for (const [actor, want] of NON_VENDORS) {
      const r = await call(actor, method, path, body);
      assert.equal(r.status, want, actor);
      clean(r.text, actor);
    }
    const b = await call("vendorB", method, path, body);
    assert.equal(b.status, forB, "vendor B: " + b.text);
    assert.ok(!/TEST Site A|WO-jobA|alpha@|TEST Vendor Alpha/.test(b.text), "vendor B saw vendor A data: " + b.text);
    assert.equal(db.workOrder.rows.find((j) => j.id === "jobA")!.status, "assigned", "vendor B changed nothing");
    assert.equal(db.workOrderEvent.rows.length, 0);

    const a = await call("vendorA", method, path, body);
    assert.equal(a.status, forA, a.text);
    clean(a.text, "vendor A");
    assert.ok(!/TEST Site B|WO-jobB/.test(a.text), "vendor A saw vendor B data");
  });
}

test("lists and counts hold only the caller's own non-draft jobs", async (t) => {
  const { call } = await setup(t);
  assert.deepEqual((await call("vendorA", "GET", "/vendor/jobs")).body.jobs.map((j: any) => j.id), ["jobA"]);
  assert.deepEqual((await call("vendorB", "GET", "/vendor/jobs")).body.jobs.map((j: any) => j.id), ["jobB"]);
  assert.deepEqual((await call("vendorA", "GET", "/vendor/dashboard")).body, { openJobs: 1, dueThisWeek: 1, rfqsAwaitingQuote: 0, quotesSubmitted: 0, billsOutstanding: { count: 0, amount: "0.00" } });
  assert.equal((await call("vendorA", "GET", "/vendor/jobs/draftA")).status, 404, "drafts are invisible");
  assert.equal((await call("vendorA", "GET", "/vendor/me")).body.user.email, "alpha@example.test");
});

test("job detail: own events and staff status moves only; staff by first name", async (t) => {
  const { call } = await setup(t);
  const r = await call("vendorA", "GET", "/vendor/jobs/jobA");
  assert.deepEqual(r.body.events.map((e: any) => [e.id, e.by, e.note, e.byOwnVendor]), [["e1", "Staff", null, false], ["e2", "Alpha", "mine", true]]);
  assert.deepEqual(r.body.products, [{ name: "RECD", model: "M1" }]);
  assert.equal(r.body.vendorNotes, "Gate 2");
  assert.equal(r.body.site.city, "Testville");
  assert.equal(r.body.canPostSiteStatus, true);
});

test("status moves go assigned -> in_progress -> completed only, log an event and tell the creator in-app", async (t) => {
  const { db, notices, call } = await setup(t);
  const move = (status: string) => call("vendorA", "POST", "/vendor/jobs/jobA/status", { status });
  assert.equal((await move("completed")).status, 409, "cannot skip");
  assert.equal((await move("cancelled")).status, 400, "vendors cannot cancel");
  assert.equal((await move("in_progress")).status, 200);
  assert.equal((await move("in_progress")).status, 409);
  assert.equal((await move("completed")).status, 200);
  assert.equal((await move("in_progress")).status, 409, "cannot reopen");
  const job = db.workOrder.rows.find((j) => j.id === "jobA")!;
  assert.ok(job.startedAt && (job as any).completedAt);
  assert.deepEqual(db.workOrderEvent.rows.map((e: any) => [e.fromStatus, e.toStatus, e.actorUserId]), [["assigned", "in_progress", "vendorA"], ["in_progress", "completed", "vendorA"]]);
  assert.deepEqual(notices.map((n) => [n.recipientId, n.templateKey, n.channels]), [
    ["staff", "staff_vendor_job_status", ["in_app"]],
    ["staff", "staff_vendor_job_status", ["in_app"]],
  ]);
});

test("timeline: another vendor's comment on the same site is blanked", async (t) => {
  const { call } = await setup(t);
  const r = await call("vendorA", "GET", "/vendor/sites/siteA/timeline");
  assert.deepEqual(r.body.events.map((e: any) => [e.id, e.comment, e.byOwnVendor]), [["se1", "our comment", true], ["se2", null, false]]);
});
