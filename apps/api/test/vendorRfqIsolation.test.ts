import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_ACTORS, fakeUsers, serveRouter, type ActorName } from "./_fakePrisma";
import { B_AMOUNT, fakeStorage, JPG, PDF, rfqWorld, SECRETS, withTransaction } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { createRfqRouter } from "../src/routes/rfqs";
import { authenticate } from "../src/middleware/auth";

// Isolation matrix, part 2: RFQ and file routes. "onlyA" invites vendor A alone; "both" invites A and B and holds B's quote.

const NON_VENDORS: [ActorName, number][] = [
  ["anon", 401], ["vendorArchived", 401], ["staff", 403], ["staffNoKeys", 403], ["customer", 403], ["internalEngineer", 403],
];

async function setup(t: any) {
  fakeUsers(t);
  const db = withTransaction(rfqWorld());
  const storage = fakeStorage();
  const notices: any[] = [];
  const notify = async (n: any) => { notices.push(n); };
  const call = await serveRouter(t, "/vendor", createVendorPortalRouter({ authenticate, db, storage, notify, strict: true }));
  return { db, storage, notices, call, notify };
}

const noSecrets = (text: string, who: string) => [...SECRETS, B_AMOUNT].forEach((s) => assert.ok(!text.includes(s), `${who} saw ${s}`));
const snapshot = (db: any) => JSON.stringify([db.rfqQuote.rows, db.rfqInvite.rows.map((i: any) => i.declinedAt), db.vendorFile.rows.map((f: any) => [f.id, f.stageEventId])]);

/** [method, path, body, vendor A status, vendor B status] */
const ROUTES: [string, string, unknown, number, number][] = [
  ["GET", "/vendor/rfqs", undefined, 200, 200],
  ["GET", "/vendor/rfqs/onlyA", undefined, 200, 404],
  ["PUT", "/vendor/rfqs/onlyA/quote", { amount: 1200 }, 200, 404],
  ["POST", "/vendor/rfqs/onlyA/withdraw", undefined, 200, 404],
  ["POST", "/vendor/rfqs/onlyA/decline", { reason: "busy" }, 200, 404],
  ["POST", "/vendor/uploads?kind=quote_doc&rfqId=onlyA&fileName=q.pdf", PDF, 201, 404],
  ["POST", "/vendor/uploads?kind=job_photo&jobId=jobA", JPG, 201, 404],
  ["POST", "/vendor/uploads?kind=status_photo&jobId=jobA", JPG, 201, 404],
  ["POST", "/vendor/files/photoA/link", { stageEventId: "seMine" }, 200, 404],
  ["GET", "/vendor/files/quoteDocA/content", undefined, 200, 404],
  ["GET", "/vendor/files/staffDoc/content", undefined, 200, 404],
  ["GET", "/vendor/files/photoA/content", undefined, 200, 404],
];

for (const [method, path, body, forA, forB] of ROUTES) {
  test(`matrix 2: ${method} ${path}`, async (t) => {
    const { db, storage, call } = await setup(t);
    const before = snapshot(db);
    for (const [actor, want] of NON_VENDORS) assert.equal((await call(actor, method, path, body)).status, want, actor);
    const b = await call("vendorB", method, path, body);
    assert.equal(b.status, forB, "vendor B: " + b.text);
    assert.ok(!/onlyA|siteA address|TEST Site A/.test(b.text) || path === "/vendor/rfqs", "vendor B saw vendor A data: " + b.text);
    assert.equal(snapshot(db), before, "nobody but vendor A changed anything");
    assert.equal(storage.files.size, 0);

    const a = await call("vendorA", method, path, body);
    assert.equal(a.status, forA, a.text);
    noSecrets(a.text, "vendor A");
  });
}

test("a vendor never sees competitors, the invite list, drafts or unsent cancellations", async (t) => {
  const { call } = await setup(t);
  const list = await call("vendorA", "GET", "/vendor/rfqs");
  assert.deepEqual(list.body.rfqs.map((r: any) => r.id).sort(), ["both", "onlyA"]);
  assert.deepEqual((await call("vendorB", "GET", "/vendor/rfqs")).body.rfqs.map((r: any) => r.id), ["both"]);
  const detail = await call("vendorA", "GET", "/vendor/rfqs/both");
  noSecrets(detail.text, "vendor A");
  assert.ok(!/TEST Vendor Beta|vB|invite|quotes/i.test(detail.text), detail.text);
  assert.equal(detail.body.mine, null);
  assert.deepEqual(detail.body.revisions, []);
  assert.deepEqual(detail.body.myFiles, []);
  assert.deepEqual(detail.body.sites, [{ companyName: "TEST Site A", address: "TEST Site A address", city: "Testville" }]);
  for (const id of ["draft", "unsent"]) assert.equal((await call("vendorA", "GET", `/vendor/rfqs/${id}`)).status, 404, id);
  for (const id of ["draftDoc", "quoteDocB"]) assert.equal((await call("vendorA", "GET", `/vendor/files/${id}/content`)).status, 404, id);
});

test("opening an RFQ records the first view for that vendor only", async (t) => {
  const { db, call } = await setup(t);
  await call("vendorA", "GET", "/vendor/rfqs/both");
  assert.deepEqual(db.rfqInvite.rows.filter((i: any) => i.rfqId === "both").map((i: any) => [i.vendorId, !!i.firstViewedAt]), [["vA", true], ["vB", false]]);
});

test("staff /rfqs routes refuse everyone without manage_rfqs and every external account", async (t) => {
  fakeUsers(t);
  const db = withTransaction(rfqWorld());
  const call = await serveRouter(t, "/rfqs", createRfqRouter({ authenticate, db, storage: fakeStorage(), notify: async () => {} }));
  const routes: [string, string, unknown?][] = [
    ["GET", "/rfqs"], ["GET", "/rfqs/vendors"], ["GET", "/rfqs/both"], ["GET", "/rfqs/files/staffDoc/content"],
    ["POST", "/rfqs", { title: "t", scope: "s", dueAt: new Date(Date.now() + 1e8).toISOString() }], ["PATCH", "/rfqs/draft", { title: "x" }],
    ["POST", "/rfqs/draft/send"], ["POST", "/rfqs/both/close"], ["POST", "/rfqs/both/extend", { dueAt: new Date(Date.now() + 1e9).toISOString() }],
    ["POST", "/rfqs/both/cancel", {}], ["POST", "/rfqs/both/award", { quoteId: "qB" }], ["POST", "/rfqs/both/files", PDF],
  ];
  const before = JSON.stringify(db.rfq.rows);
  for (const [method, path, body] of routes) {
    for (const actor of [...ALL_ACTORS, "staffNoKeys", "internalEngineer", "vendorArchived"] as const) {
      if (actor === "staff") continue;
      const want = actor === "anon" || actor === "vendorArchived" ? 401 : 403;
      assert.equal((await call(actor, method, path, body)).status, want, `${actor} ${method} ${path}`);
    }
  }
  assert.equal(JSON.stringify(db.rfq.rows), before);
  assert.equal((await call("staff", "GET", "/rfqs/both")).status, 200);
});
