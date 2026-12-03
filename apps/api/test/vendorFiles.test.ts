import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeUsers, serveRouter } from "./_fakePrisma";
import { fakeStorage, JPG, PDF, rfqWorld, withTransaction } from "./_vendorWorld";
import { createVendorPortalRouter } from "../src/routes/vendorPortal";
import { authenticate } from "../src/middleware/auth";
import { StorageUnavailableError } from "../src/lib/portalStorage";

async function setup(t: any, storage = fakeStorage()) {
  fakeUsers(t);
  const db = withTransaction(rfqWorld());
  const call = await serveRouter(t, "/vendor", createVendorPortalRouter({ authenticate, db, storage, notify: async () => {}, strict: true }));
  return { db, call, storage };
}
const upload = "/vendor/uploads?kind=job_photo&jobId=jobA";

test("the type comes from the file signature, photos must be images, and 4 MB is the cap", async (t) => {
  const { call, storage } = await setup(t);
  assert.equal((await call("vendorA", "POST", upload, Buffer.from("<html>not a photo</html>"))).status, 415);
  assert.equal((await call("vendorA", "POST", upload, PDF)).status, 415, "a PDF is not a job photo");
  assert.equal((await call("vendorA", "POST", upload, Buffer.concat([JPG, Buffer.alloc(4 * 1024 * 1024)]))).status, 413);
  assert.equal((await call("vendorA", "POST", "/vendor/uploads?kind=rfq_doc&rfqId=onlyA", PDF)).status, 400, "vendors cannot add staff documents");
  assert.equal(storage.files.size, 0);
});

test("the storage path is built by the server and the name is cleaned", async (t) => {
  const { db, call, storage } = await setup(t);
  const r = await call("vendorA", "POST", upload + "&fileName=" + encodeURIComponent("../../x\"y.jpg"), JPG);
  assert.equal(r.status, 201, r.text);
  assert.match([...storage.files.keys()][0], /^vendor\/vA\/\d{4}\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(r.body.fileName, ".._.._x_y.jpg");
  assert.ok(!("storagePath" in r.body));
  assert.deepEqual(db.workOrderEvent.rows.map((e: any) => e.kind), ["photo"]);
});

test("unconfigured storage is a 503 and leaves no row", async (t) => {
  const storage = fakeStorage();
  storage.put = async () => { throw new StorageUnavailableError(); };
  const { db, call } = await setup(t, storage);
  const before = db.vendorFile.rows.length;
  assert.equal((await call("vendorA", "POST", upload, JPG)).status, 503);
  assert.equal(db.vendorFile.rows.length, before);
});

test("a status photo links only to the uploader's own stage event on its job's site", async (t) => {
  const { db, call } = await setup(t);
  const link = (stageEventId: string) => call("vendorA", "POST", "/vendor/files/photoA/link", { stageEventId });
  assert.equal((await link("se1")).status, 404, "not posted by this user");
  assert.equal((await link("se3")).status, 404, "another vendor's site");
  assert.equal((await link("seMine")).status, 200);
  assert.equal(db.vendorFile.rows.find((f: any) => f.id === "photoA")!.stageEventId, "seMine");
});

test("quote attachments must be the vendor's own uploads for that RFQ", async (t) => {
  const { db, call } = await setup(t);
  const put = (fileIds: string[]) => call("vendorA", "PUT", "/vendor/rfqs/onlyA/quote", { amount: 10, fileIds });
  assert.equal((await put(["quoteDocB"])).status, 400);
  assert.equal((await put(["staffDoc"])).status, 400);
  assert.equal((await put(["quoteDocA"])).status, 200);
  assert.equal(db.vendorFile.rows.find((f: any) => f.id === "quoteDocA")!.quoteId, "qA1");
});

test("downloads are served as attachments-safe inline files", async (t) => {
  const { call } = await setup(t);
  const r = await call("vendorA", "GET", "/vendor/files/staffDoc/content");
  assert.equal(r.status, 200);
  assert.match(r.text, /^%PDF/);
});
