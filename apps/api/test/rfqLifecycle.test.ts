import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { fakeUsers, serveRouter } from "./_fakePrisma";
import { fakeStorage, rfqWorld, withTransaction } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { createRfqRouter } from "../src/routes/rfqs";
import { authenticate } from "../src/middleware/auth";
import { awardable, nextRfqNumber, quotingOpen } from "../src/services/rfq";

async function setup(t: any, start = new Date("2026-12-04T06:00:00.000Z")) {
  fakeUsers(t);
  const clock = { now: start };
  const now = () => clock.now;
  const db = withTransaction(rfqWorld(start));
  const notices: any[] = [];
  const notify = async (n: any) => { notices.push(n); };
  const storage = fakeStorage();
  const app = express.Router();
  app.use("/vendor", createVendorPortalRouter({ authenticate, db, storage, notify, now, strict: true }));
  app.use("/rfqs", createRfqRouter({ authenticate, db, storage, notify, now }));
  const call = await serveRouter(t, "/", app);
  const quote = (actor: "vendorA" | "vendorB", rfqId: string, amount: number) => call(actor, "PUT", `/vendor/rfqs/${rfqId}/quote`, { amount, gstPercent: 18 });
  return { db, call, quote, notices, clock, storage };
}

const later = (d: Date, ms: number) => new Date(d.getTime() + ms);

test("the server clock decides: open strictly before the deadline instant (6:00 pm IST)", () => {
  const rfq = { status: "sent", dueAt: "2026-12-10T18:00:00+05:30" };
  assert.equal(quotingOpen(rfq, new Date("2026-12-10T12:29:59.999Z")), true);
  assert.equal(quotingOpen(rfq, new Date("2026-12-10T12:30:00.000Z")), false);
  assert.equal(awardable(rfq, new Date("2026-12-10T12:00:00Z")), false);
  assert.equal(awardable(rfq, new Date("2026-12-10T12:30:00Z")), true);
  assert.equal(awardable({ status: "closed", dueAt: "2030-01-01T00:00:00Z" }, new Date()), true);
  assert.equal(quotingOpen({ status: "closed", dueAt: "2030-01-01T00:00:00Z" }, new Date()), false);
});

test("RFQ numbers count per Indian fiscal year", async () => {
  const seen: any[] = [];
  const tx = { documentSequence: { upsert: async (args: any) => { seen.push(args.where.docType_fiscalYear); return { lastNumber: 7 }; } } };
  assert.equal(await nextRfqNumber(tx, new Date("2027-03-31T18:00:00Z")), "RFQ/2026-27/0007");
  assert.equal(await nextRfqNumber(tx, new Date("2027-03-31T19:00:00Z")), "RFQ/2027-28/0007");
  assert.deepEqual(seen[0], { docType: "rfq", fiscalYear: "2026-27" });
});

test("create, send: numbered draft, approved vendors only, invitations without extra fields", async (t) => {
  const { db, call, notices, clock } = await setup(t);
  const body = { title: "TEST ducting", scope: "Supply", dueAt: later(clock.now, 3 * 86400_000).toISOString(), siteIds: ["siteA"], vendorIds: ["vA", "vB"] };
  db.vendor.rows.push({ id: "vP", name: "Pending", status: "pending" } as any);
  assert.equal((await call("staff", "POST", "/rfqs", { ...body, vendorIds: ["vA", "vP"] })).status, 400);
  assert.equal((await call("staff", "POST", "/rfqs", { ...body, dueAt: later(clock.now, -1000).toISOString() })).status, 400);
  const created = await call("staff", "POST", "/rfqs", body);
  assert.equal(created.status, 201, created.text);
  assert.equal(created.body.rfqNumber, "RFQ/2026-27/0001");
  assert.equal(created.body.status, "draft");
  assert.equal(notices.length, 0);
  assert.equal((await call("vendorA", "GET", `/vendor/rfqs/${created.body.id}`)).status, 404);

  assert.equal((await call("staff", "POST", `/rfqs/${created.body.id}/send`)).status, 200);
  assert.equal((await call("staff", "POST", `/rfqs/${created.body.id}/send`)).status, 409);
  assert.equal((await call("staff", "PATCH", `/rfqs/${created.body.id}`, { title: "changed" })).status, 409);
  assert.deepEqual(notices.map((n) => [n.recipientId, n.templateKey, Object.keys(n.data).sort()]), [
    ["vendorA", "vendor_rfq_invited", ["dueAt", "rfqNumber", "title"]],
    ["vendorB", "vendor_rfq_invited", ["dueAt", "rfqNumber", "title"]],
  ]);
  assert.equal((await call("vendorA", "GET", `/vendor/rfqs/${created.body.id}`)).status, 200);
});

test("quote, revise, withdraw, re-quote, decline: revisions count up and every save is kept", async (t) => {
  const { db, call, quote, notices } = await setup(t);
  assert.equal((await quote("vendorA", "both", 500)).body.mine.revision, 1);
  const revised = await quote("vendorA", "both", 450.5);
  assert.deepEqual([revised.body.mine.revision, revised.body.mine.amount], [2, "450.50"]);
  assert.equal((await call("vendorA", "POST", "/vendor/rfqs/both/withdraw")).status, 200);
  assert.equal((await call("vendorA", "POST", "/vendor/rfqs/both/withdraw")).status, 409);
  assert.equal((await quote("vendorA", "both", 440)).body.mine.revision, 3);
  assert.equal((await call("vendorA", "POST", "/vendor/rfqs/both/decline", { reason: "busy" })).status, 200);
  const mine = () => db.rfqQuote.rows.find((q: any) => q.rfqId === "both" && q.vendorId === "vA") as any;
  assert.equal(mine().status, "withdrawn", "declining withdraws the live quote");
  assert.equal((await quote("vendorA", "both", 430)).body.mine.status, "submitted");
  assert.equal(db.rfqInvite.rows.find((i: any) => i.id === "i-both-vA")!.declinedAt, null, "quoting puts the vendor back in");
  assert.deepEqual(db.rfqQuoteRevision.rows.map((r: any) => [r.revision, r.amount]), [[1, "500.00"], [2, "450.50"], [3, "440.00"], [4, "430.00"]]);
  assert.equal(db.rfqQuote.rows.find((q: any) => q.id === "qB")!.status, "submitted", "the other vendor's quote is untouched");
  assert.ok(notices.every((n) => n.templateKey === "staff_quote_received" && n.recipientId === "staff" && !("amount" in n.data)));
  assert.equal((await quote("vendorA", "both", -5)).status, 400);
});

test("after the deadline nothing changes; extending reopens and tells the invitees", async (t) => {
  const { call, quote, notices, clock } = await setup(t);
  clock.now = later(clock.now, 2 * 86400_000);
  assert.equal((await quote("vendorB", "both", 100)).status, 409);
  assert.equal((await call("vendorB", "POST", "/vendor/rfqs/both/withdraw")).status, 409);
  assert.equal((await call("vendorB", "POST", "/vendor/rfqs/both/decline", {})).status, 409);
  assert.equal((await call("vendorB", "POST", "/vendor/uploads?kind=quote_doc&rfqId=both", Buffer.from("%PDF-1.4 x test"))).status, 409);
  assert.equal((await call("staff", "POST", "/rfqs/both/close")).status, 200);
  assert.equal((await call("staff", "POST", "/rfqs/both/extend", { dueAt: later(clock.now, -1).toISOString() })).status, 400);
  assert.equal((await call("staff", "POST", "/rfqs/both/extend", { dueAt: later(clock.now, 86400_000).toISOString() })).status, 200);
  assert.deepEqual(notices.map((n) => n.data.change), ["extended", "extended"]);
  assert.equal((await quote("vendorB", "both", 100)).status, 200);
});

test("award: closed first, a quote of this RFQ, one winner, optional job, results with no names or amounts", async (t) => {
  const { db, call, quote, notices } = await setup(t);
  await quote("vendorA", "both", 500);
  const qA = db.rfqQuote.rows.find((q: any) => q.rfqId === "both" && q.vendorId === "vA")!;
  assert.equal((await call("staff", "POST", "/rfqs/both/award", { quoteId: qA.id })).status, 409, "still open");
  await call("staff", "POST", "/rfqs/both/close");
  assert.equal((await call("staff", "POST", "/rfqs/both/award", { quoteId: "qA1" })).status, 400, "quote of another RFQ");
  assert.equal((await call("staff", "POST", "/rfqs/both/award", { quoteId: qA.id, createJob: { siteId: "siteB", title: "TEST job" } })).status, 400, "site not on the RFQ");
  notices.length = 0;
  const r = await call("staff", "POST", "/rfqs/both/award", { quoteId: qA.id, createJob: { siteId: "siteA", title: "TEST job" } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(db.rfqQuote.rows.filter((q: any) => q.rfqId === "both").map((q: any) => [q.vendorId, q.status]).sort(), [["vA", "awarded"], ["vB", "not_awarded"]]);
  const job = db.workOrder.rows.find((j: any) => j.id === r.body.workOrderId) as any;
  assert.deepEqual([job.vendorId, job.rfqId, job.status, job.siteId], ["vA", "both", "assigned", "siteA"]);
  assert.deepEqual(notices.map((n) => [n.recipientId, n.templateKey, n.data.result]).sort(), [
    ["vendorA", "vendor_job_assigned", undefined], ["vendorA", "vendor_rfq_result", "awarded"], ["vendorB", "vendor_rfq_result", "not_awarded"],
  ]);
  for (const n of notices) assert.ok(!JSON.stringify(n.data).match(/500|987654|Alpha|Beta/), JSON.stringify(n.data));
  const loser = await call("vendorB", "GET", "/vendor/rfqs/both");
  assert.equal(loser.body.result, "not_awarded");
  assert.ok(!/500\.00|Alpha|awardedQuote/.test(loser.text));
  assert.equal((await call("vendorA", "GET", "/vendor/rfqs/both")).body.result, "awarded");
  assert.equal((await call("staff", "POST", "/rfqs/both/award", { quoteId: qA.id })).status, 409);
  assert.equal((await call("staff", "POST", "/rfqs/both/cancel", {})).status, 409);
});

test("cancel tells invitees only when the RFQ had been sent", async (t) => {
  const { call, notices } = await setup(t);
  assert.equal((await call("staff", "POST", "/rfqs/draft/cancel", {})).status, 200);
  assert.equal(notices.length, 0);
  assert.equal((await call("staff", "POST", "/rfqs/onlyA/cancel", { reason: "not needed" })).status, 200);
  assert.deepEqual(notices.map((n) => [n.recipientId, n.templateKey, n.data.change]), [["vendorA", "vendor_rfq_changed", "cancelled"]]);
});

test("staff compare view holds every quote and its revisions", async (t) => {
  const { call, quote } = await setup(t);
  await quote("vendorA", "both", 500);
  const r = await call("staff", "GET", "/rfqs/both");
  assert.deepEqual(r.body.quotes.map((q: any) => [q.vendorName, q.revisions.length]).sort(), [["TEST Vendor Alpha", 1], ["TEST Vendor Beta", 0]]);
  assert.equal(r.body.invites.length, 2);
});
