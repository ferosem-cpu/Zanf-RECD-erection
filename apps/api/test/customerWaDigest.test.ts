import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDigestText, changesFrom, createDigestRunner, DIGEST_GROUP, inSendWindow, isDigestRow, istDayKey, parseDigestPolicy,
  reauthorizeDigestRow, sendWindowEnd, visibleTo, type DigestCustomerData, type DigestEvent, type DigestSite,
} from "../src/services/customerWaDigest";
import { createBridgeService, type NewOutbox, type OtpUserLoader, type OutboxRow, type WaBridgeStore } from "../src/services/whatsappBridge";
import { fakeNormalise } from "./_fakeWaPhone";

const P1 = "+910000000001", P2 = "+910000000002", P3 = "+910000000003", PT = "+910000000009";
// 18:30 IST on 11 Dec 2026.
const RUN = new Date("2026-12-11T13:00:00Z");
const CUST = "custA";
const sites: DigestSite[] = [
  { id: "s1", name: "HSBC Bank", orderNumber: "ORD-1", locationId: "locBLR" },
  { id: "s2", name: "New Age Consumer", orderNumber: "ORD-2", locationId: "locBLR" },
  { id: "s3", name: "NMPA", orderNumber: "ORD-3", locationId: "locMLR" },
];
const ev = (siteId: string, stage: [string, string, number], status: [string, string], at: string, postponedTo: string | null = null): DigestEvent => ({
  siteId, stageId: stage[0], stageLabel: stage[1], stageSeq: stage[2], statusKey: status[0], statusLabel: status[1], postponedTo, createdAt: new Date(at),
});
const ORDER: [string, string, number] = ["st1", "Order received", 1];
const COMM: [string, string, number] = ["st11", "Commissioned", 11];
const SIGN: [string, string, number] = ["st12", "Customer sign-off", 12];
const INST: [string, string, number] = ["st8", "Installing", 8];
const PENDING: [string, string] = ["pending", "Pending"], DONE: [string, string] = ["done", "Completed"], POSTPONE: [string, string] = ["postpone_to_tomorrow", "Postpone to"];

const data = (): DigestCustomerData => ({
  customerName: "ACME SALES PVT LTD",
  sites,
  inWindow: [
    ev("s1", ORDER, PENDING, "2026-12-11T05:00:00Z"),
    ev("s2", COMM, PENDING, "2026-12-11T06:00:00Z"),
    ev("s2", COMM, DONE, "2026-12-11T07:00:00Z"),
    ev("s2", SIGN, DONE, "2026-12-11T07:05:00Z"),
    ev("s3", INST, PENDING, "2026-12-11T08:00:00Z"), // same as before: not news
  ],
  priorLatest: [
    ev("s1", ORDER, POSTPONE, "2026-12-04T05:00:00Z", "2026-12-05"),
    ev("s3", INST, PENDING, "2026-12-01T05:00:00Z"),
  ],
});

test("only stages whose status changed are listed, last status of the day wins, in stage order", () => {
  const c = changesFrom(sites, data().inWindow, data().priorLatest);
  assert.deepEqual(c.map((x) => x.site.id), ["s1", "s2"]);
  assert.deepEqual(c[0].lines.map((l) => l.text), ["Order received: Pending"]);
  assert.deepEqual(c[1].lines.map((l) => l.text), ["Commissioned: Completed", "Customer sign-off: Completed"]);
});

test("a new postpone date counts as a change and shows the date", () => {
  const c = changesFrom(sites, [ev("s1", ORDER, POSTPONE, "2026-12-11T05:00:00Z", "2026-12-14")], [ev("s1", ORDER, POSTPONE, "2026-12-04T05:00:00Z", "2026-12-05")]);
  assert.deepEqual(c[0].lines.map((l) => l.text), ["Order received: Postpone to 14 Dec 2026"]);
});

test("location users see only their location's sites; customer admins see all", () => {
  const c = changesFrom(sites, data().inWindow, data().priorLatest);
  assert.equal(visibleTo(c, null).length, 2);
  assert.equal(visibleTo(c, "locBLR").length, 2);
  assert.equal(visibleTo(c, "locMLR").length, 0);
});

test("text: header, numbered sites with order numbers, portal link, no comments", () => {
  const t = buildDigestText({ customerName: "ACME SALES PVT LTD", day: RUN, changes: changesFrom(sites, data().inWindow, data().priorLatest), portalBase: "https://portal.zanf.org/" });
  assert.match(t, /^\*Zan-F: today's site updates\*\nACME SALES PVT LTD, 11 Dec 2026\n/);
  assert.match(t, /1\. HSBC Bank \(ORD-1\)\n   - Order received: Pending\n2\. New Age Consumer \(ORD-2\)\n   - Commissioned: Completed\n   - Customer sign-off: Completed/);
  assert.match(t, /Details: https:\/\/portal\.zanf\.org\/sites/);
  assert.match(buildDigestText({ customerName: "X", day: RUN, changes: [], portalBase: "p", test: true }), /^\[TEST\] /);
});

test("policy: off unless enabled AND the customer is listed; junk ids dropped", () => {
  assert.equal(parseDigestPolicy({}).enabled, false);
  const p = parseDigestPolicy({ CUSTOMER_WA_DIGEST_ENABLED: "TRUE", CUSTOMER_WA_DIGEST_CUSTOMERS: " custA , bad id!, ", CUSTOMER_WA_DIGEST_TEST_USERS: "" });
  assert.equal(p.enabled, true);
  assert.deepEqual([...p.customers], ["custA"]);
  assert.equal(p.testUsers.size, 0);
});

test("IST helpers: send window 09:00-20:00 IST, day key, window end", () => {
  assert.equal(inSendWindow(new Date("2026-12-11T03:29:00Z")), false); // 08:59 IST
  assert.equal(inSendWindow(new Date("2026-12-11T03:30:00Z")), true); // 09:00 IST
  assert.equal(inSendWindow(new Date("2026-12-11T14:29:00Z")), true); // 19:59 IST
  assert.equal(inSendWindow(new Date("2026-12-11T14:30:00Z")), false); // 20:00 IST
  assert.equal(istDayKey(new Date("2026-12-11T19:00:00Z")), "20261212"); // 00:30 IST next day
  assert.equal(sendWindowEnd(RUN).toISOString(), "2026-12-11T14:30:00.000Z");
});

type U = { id: string; isActive: boolean; roleKey: string; customerId: string | null; phone: string | null; locationId: string | null };
const cu = (id: string, phone: string | null, locationId: string | null, over: Partial<U> = {}): U => ({ id, isActive: true, roleKey: "customer", customerId: CUST, phone, locationId, ...over });

function world(opts: { env?: Record<string, string>; users?: U[]; now?: Date } = {}) {
  const env: Record<string, string | undefined> = opts.env ?? { CUSTOMER_WA_DIGEST_ENABLED: "true", CUSTOMER_WA_DIGEST_CUSTOMERS: CUST };
  const users = opts.users ?? [cu("admin", P1, null), cu("blr", P2, "locBLR"), cu("mlr", P3, "locMLR"), cu("tester", PT, null, { customerId: "other" })];
  let now = opts.now ?? RUN;
  const rows: OutboxRow[] = [];
  const loadUser: OtpUserLoader = async (id) => {
    const u = users.find((x) => x.id === id);
    return u ? { isActive: u.isActive, roleKey: u.roleKey, customerId: u.customerId, phoneE164: fakeNormalise(u.phone ?? "") } : null;
  };
  const insert = async (row: NewOutbox) => { if (!rows.some((r) => r.inboundId === row.inboundId)) rows.push({ ...row, id: "o" + rows.length, status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null }); };
  const policy = () => parseDigestPolicy(env);
  const run = createDigestRunner({
    policy, loadCustomer: async (id) => (id === CUST ? data() : null),
    portalUsers: async (c) => users.filter((u) => u.customerId === c && u.isActive && u.roleKey === "customer").map((u) => ({ id: u.id, locationId: u.locationId })),
    loadUser, insert, portalBase: "https://portal.zanf.org", now: () => now,
  });
  const store = {
    async getOutbox(id: string) { return rows.find((r) => r.id === id) ?? null; },
    async updateOutboxIf(id: string, g: any, patch: any) { const r = rows.find((x) => x.id === id); if (!r || !g.statusIn.includes(r.status)) return false; Object.assign(r, patch); return true; },
    async expireOutbox() {},
    async leaseOutbox(keyId: string, n: Date, leaseMs: number) {
      const out = rows.filter((r) => r.status === "pending");
      for (const r of out) Object.assign(r, { status: "leased", leasedKeyId: keyId, leaseUntil: new Date(n.getTime() + leaseMs) });
      return out.map((r) => ({ ...r }));
    },
    async listStaleJobs() { return []; },
  } as unknown as WaBridgeStore;
  const bridge = createBridgeService({
    store, senders: {} as never, otpUser: loadUser, digestPolicy: policy,
    openTurn: async () => ({ ok: false, reason: "x" }), runTurn: async () => ({}) as never, buildSystemPrompt: async () => "",
    sanitizeReply: (s) => s, sanitizeHistory: () => [], newDeadline: () => ({}) as never, now: () => now, newToken: () => "t",
  });
  return { env, users, rows, run, bridge, loadUser, policy, setNow: (d: Date) => { now = d; } };
}

test("off by default: nothing queued", async () => {
  const w = world({ env: {} });
  const r = await w.run();
  assert.equal(r.queued, 0);
  assert.equal(w.rows.length, 0);
});

test("enabled but customer not listed: nothing queued", async () => {
  const w = world({ env: { CUSTOMER_WA_DIGEST_ENABLED: "true", CUSTOMER_WA_DIGEST_CUSTOMERS: "someoneElse" } });
  assert.equal((await w.run()).queued, 0);
});

test("one row per portal user who has something to see, number from their row, scoped to their location; idempotent per day", async () => {
  const w = world();
  const r = await w.run();
  assert.equal(r.queued, 2, JSON.stringify(r));
  assert.deepEqual(w.rows.map((x) => x.recipientPhone).sort(), [P1, P2]); // Mangalore user had no change
  for (const row of w.rows) {
    assert.equal(row.waGroup, DIGEST_GROUP);
    assert.ok(isDigestRow(row));
    assert.match(row.inboundId, /:20261211$/);
    assert.ok(row.expiresAt.getTime() <= sendWindowEnd(RUN).getTime());
  }
  await w.run();
  assert.equal(w.rows.length, 2, "second run the same day queues nothing new");
});

test("test mode: the summary goes only to the test users, never to the customer's own users", async () => {
  const w = world({ env: { CUSTOMER_WA_DIGEST_ENABLED: "true", CUSTOMER_WA_DIGEST_CUSTOMERS: CUST, CUSTOMER_WA_DIGEST_TEST_USERS: "tester" } });
  const r = await w.run();
  assert.equal(r.testMode, true);
  assert.equal(r.queued, 1);
  assert.equal(w.rows[0].recipientPhone, PT);
  assert.match(w.rows[0].text!, /^\[TEST\] /);
  assert.match(w.rows[0].text!, /HSBC Bank[\s\S]*New Age Consumer/);
});

test("outside 09:00-20:00 IST the run queues nothing", async () => {
  const w = world({ now: new Date("2026-12-11T16:00:00Z") }); // 21:30 IST
  assert.equal((await w.run()).queued, 0);
});

test("dry run returns previews and queues nothing", async () => {
  const w = world({ env: {} });
  const r = await w.run({ dryRun: true, customerIds: [CUST] });
  assert.equal(w.rows.length, 0);
  assert.equal(r.previews!.length, 2);
});

test("bridge poll hands queued rows over while allowed; switching off discards them", async () => {
  const w = world();
  await w.run();
  const first = await w.bridge.poll("k1", 5);
  assert.equal(first.items.length, 2);
  const claim = await w.bridge.claim("k1", first.items[0].outboxId);
  assert.equal(claim.status, 200);

  const w2 = world();
  await w2.run();
  w2.env.CUSTOMER_WA_DIGEST_ENABLED = "false";
  assert.equal((await w2.bridge.poll("k1", 5)).items.length, 0);
  assert.ok(w2.rows.every((r) => r.status === "discarded" && r.text === null));
});

test("bridge refuses after 20:00 IST, after the day changes, or when the number on the row changed", async () => {
  const w = world();
  await w.run();
  const row = w.rows[0];
  const deps = { policy: w.policy, loadUser: w.loadUser };
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: RUN }), true);
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: new Date("2026-12-11T14:31:00Z") }), false);
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: new Date("2026-12-12T05:00:00Z") }), false);
  assert.equal(await reauthorizeDigestRow({ ...row, recipientPhone: P3 }, { ...deps, now: RUN }), false);
  const u = w.users.find((x) => x.id === row.mappingId.slice(7))!;
  u.isActive = false;
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: RUN }), false);
});

test("half-marked digest rows never take the normal reply path", async () => {
  const w = world();
  w.rows.push({ id: "x1", inboundId: "digest:bad", mappingId: "m1", waGroup: "customer", recipientPhone: P1, recipientLid: null, text: "hi", status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null, expiresAt: new Date(RUN.getTime() + 3600_000) });
  assert.equal((await w.bridge.poll("k1", 5)).items.length, 0);
  assert.equal(w.rows[0].status, "discarded");
});
