import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJobNoticeText, createJobNoticeQueue, isJobNoticeRow, JOB_NOTICE_GROUP, type JobNoticeData } from "../src/services/vendorJobWhatsapp";
import { createBridgeService, type NewOutbox, type OtpUserLoader, type OutboxRow, type WaBridgeStore } from "../src/services/whatsappBridge";
import { parseVendorWaPolicy, vendorWaAllowed } from "../src/services/vendorWaPolicy";
import { fakeNormalise } from "./_fakeWaPhone";

const P1 = "+910000000001", P2 = "+910000000002";
const job = (over: Partial<JobNoticeData> = {}): JobNoticeData => ({
  workOrderId: "wo1", vendorId: "vA", status: "assigned", vendorName: "Alpha Erectors", workOrderNumber: "WO-2026-00007", title: "RECD installation",
  dueDate: new Date("2026-12-10T06:00:00Z"), scheduledDate: null, orderNumber: "ORD-0042", siteName: "Acme Plant 2",
  address: "12 Main Road, Ambattur, Chennai 600058", mapUrl: "https://maps.google.com/?q=13.1,80.2", dgKva: 500, dgModel: "Cummins C500",
  contacts: [{ name: "Ravi", role: "Facility manager", phone: "+919800000000" }],
  recds: [{ name: "Platino RECD", model: "PR-500", ratingSpec: "CPCB IV+", kva: 500, qty: 2 }, { name: "Platino RECD", model: "PR-250", ratingSpec: null, kva: 250, qty: 1 }],
  ...over,
});
type U = { id: string; isActive: boolean; roleKey: string; customerId: string | null; phone: string | null; vendorId: string | null; vendorBlocked: boolean };
const eng = (id: string, phone: string | null, over: Partial<U> = {}): U => ({ id, isActive: true, roleKey: "erection_engineer", customerId: null, phone, vendorId: "vA", vendorBlocked: false, ...over });

function world(opts: { users?: U[]; env?: Record<string, string>; job?: JobNoticeData | null } = {}) {
  const users = opts.users ?? [eng("u1", P1), eng("u2", P2)];
  const env = opts.env ?? { VENDOR_WHATSAPP_ENABLED: "true" };
  let current: JobNoticeData | null = opts.job === undefined ? job() : opts.job;
  const rows: OutboxRow[] = [];
  const loadUser: OtpUserLoader = async (id) => {
    const u = users.find((x) => x.id === id);
    return u ? { isActive: u.isActive, roleKey: u.roleKey, customerId: u.customerId, phoneE164: fakeNormalise(u.phone ?? ""), vendorId: u.vendorId, vendorBlocked: u.vendorBlocked } : null;
  };
  const allowed = (p: string) => vendorWaAllowed(parseVendorWaPolicy(env, fakeNormalise), p);
  const insert = async (row: NewOutbox) => { if (!rows.some((r) => r.inboundId === row.inboundId)) rows.push({ ...row, id: "o" + rows.length, status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null }); };
  const queue = createJobNoticeQueue({ loadJob: async () => current, vendorUserIds: async (v) => users.filter((u) => u.vendorId === v).map((u) => u.id), loadUser, allowed, insert, now: () => new Date("2026-12-04T09:00:00Z") });
  const store = {
    async getOutbox(id: string) { return rows.find((r) => r.id === id) ?? null; },
    async updateOutboxIf(id: string, g: any, patch: any) { const r = rows.find((x) => x.id === id); if (!r || !g.statusIn.includes(r.status)) return false; Object.assign(r, patch); return true; },
    async expireOutbox() {},
    async leaseOutbox(keyId: string, now: Date, leaseMs: number) {
      const out = rows.filter((r) => r.status === "pending");
      for (const r of out) Object.assign(r, { status: "leased", leasedKeyId: keyId, leaseUntil: new Date(now.getTime() + leaseMs) });
      return out.map((r) => ({ ...r }));
    },
    async listStaleJobs() { return []; },
  } as unknown as WaBridgeStore;
  const bridge = createBridgeService({
    store, senders: {} as never, otpUser: loadUser, vendorWaAllowed: allowed, jobForNotice: async () => current,
    openTurn: async () => ({ ok: false, reason: "x" }), runTurn: async () => ({}) as never, buildSystemPrompt: async () => "",
    sanitizeReply: (s) => s, sanitizeHistory: () => [], newDeadline: () => ({}) as never, now: () => new Date(), newToken: () => "t",
  });
  return { users, env, rows, queue, bridge, setJob: (j: JobNoticeData | null) => { current = j; } };
}

test("message carries address, contact person, DG kVA, RECD rating, kVA and number of RECDs", () => {
  const t = buildJobNoticeText(job());
  for (const s of ["WO-2026-00007", "ORD-0042", "Acme Plant 2", "12 Main Road, Ambattur, Chennai 600058", "maps.google.com", "Ravi (Facility manager) +919800000000",
    "DG set: 500 kVA, Cummins C500", "RECDs: 3", "2 x Platino RECD, rating CPCB IV+, 500 kVA", "1 x Platino RECD, 250 kVA", "Due by: 10 Dec 2026", "https://vendor.zanf.org/jobs/wo1"]) {
    assert.ok(t.includes(s), "missing: " + s + "\n" + t);
  }
  assert.doesNotMatch(t, /\n\n\n/);
});

test("missing address and contacts are said plainly, not left blank", () => {
  const t = buildJobNoticeText(job({ address: null, mapUrl: null, contacts: [], dgKva: null, dgModel: null }));
  assert.match(t, /Address: not recorded yet/);
  assert.match(t, /Contact person:\n- not recorded yet/);
  assert.doesNotMatch(t, /DG set/);
});

test("queues one row per eligible engineer, number from the user's row, marked as a job notice", async () => {
  const w = world();
  assert.deepEqual(await w.queue("wo1"), { queued: 2 });
  assert.deepEqual(w.rows.map((r) => r.recipientPhone).sort(), [P1, P2]);
  for (const r of w.rows) {
    assert.equal(r.waGroup, JOB_NOTICE_GROUP);
    assert.ok(isJobNoticeRow(r));
    assert.match(r.text!, /new job assigned to Alpha Erectors/);
  }
  assert.deepEqual(await w.queue("wo1"), { queued: 2 }, "same bucket: idempotent");
  assert.equal(w.rows.length, 2);
});

test("nothing is queued while vendor WhatsApp is off, for drafts, cancelled jobs or other vendors' users", async () => {
  assert.equal((await world({ env: {} }).queue("wo1")).queued, 0);
  assert.equal((await world({ env: { VENDOR_WHATSAPP_ENABLED: "false" } }).queue("wo1")).queued, 0);
  assert.equal((await world({ job: job({ status: "draft" }) }).queue("wo1")).queued, 0);
  assert.equal((await world({ job: job({ status: "cancelled" }) }).queue("wo1")).queued, 0);
  assert.equal((await world({ job: null }).queue("wo1")).queued, 0);
  const w = world({ users: [eng("u1", P1, { vendorBlocked: true }), eng("u2", P2, { isActive: false }), eng("u3", "+910000000003", { roleKey: "customer" }), eng("u4", null)] });
  assert.equal((await w.queue("wo1")).queued, 0);
});

test("allow-list limits the recipients; a shared number gets one message", async () => {
  const w = world({ env: { VENDOR_WHATSAPP_ALLOWLIST: P2 }, users: [eng("u1", P1), eng("u2", P2), eng("u3", P2)] });
  assert.equal((await w.queue("wo1")).queued, 1);
  assert.equal(w.rows[0].recipientPhone, P2);
});

test("bridge sends the notice only while the job is still that vendor's and the engineer still qualifies", async () => {
  const w = world();
  await w.queue("wo1");
  const polled = await w.bridge.poll("k1", 10);
  assert.equal(polled.items.length, 2);
  const c = await w.bridge.claim("k1", polled.items[0].outboxId);
  assert.equal(c.status, 200);

  w.setJob(job({ vendorId: "vB" }));
  const c2 = await w.bridge.claim("k1", polled.items[1].outboxId);
  assert.equal(c2.status, 410, "job moved to another vendor: discarded");
  assert.equal(w.rows[1].status, "discarded");
  assert.equal(w.rows[1].text, null);
});

test("bridge discards when the number changed or vendor WhatsApp was switched off after queueing", async () => {
  const w = world();
  await w.queue("wo1");
  w.users[0].phone = "+910000000009";
  w.env.VENDOR_WHATSAPP_ENABLED = "false";
  const polled = await w.bridge.poll("k1", 10);
  assert.equal(polled.items.length, 0);
  assert.ok(w.rows.every((r) => r.status === "discarded" && r.text === null));
});

test("a half-marked job row never takes the agent-reply path", async () => {
  const w = world();
  w.rows.push({ id: "x", inboundId: "job:bad", mappingId: "m1", waGroup: "engineer", recipientPhone: P1, recipientLid: null, text: "hi", status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null, expiresAt: new Date(Date.now() + 60_000) });
  const polled = await w.bridge.poll("k1", 10);
  assert.equal(polled.items.length, 0);
  assert.equal(w.rows[0].status, "discarded");
});
