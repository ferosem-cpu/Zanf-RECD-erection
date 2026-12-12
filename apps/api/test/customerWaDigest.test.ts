import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDigestText, changesFrom, createDigestRunner, DIGEST_GROUP, inSendWindow, isDigestRow, istDayKey, parseDigestPolicy,
  reauthorizeDigestRow, sendWindowEnd, visibleTo, type DigestCustomerData, type DigestEvent, type DigestSite,
} from "../src/services/customerWaDigest";
import {
  APPROVAL_GROUP, createApprovalService, isApprovalRow, parseApprovalCommand, reauthorizeApprovalRow, buildApprovalText,
  type DigestDraft, type DraftStore,
} from "../src/services/customerWaDigestApproval";
import { createCustomerWaDigestDraftsRouter } from "../src/routes/customerWaDigestDrafts";
import { createBridgeService, type InboundRow, type NewOutbox, type OtpUserLoader, type OutboxRow, type WaBridgeStore } from "../src/services/whatsappBridge";
import type { MappingRow, WaUserContext } from "../src/agent/whatsapp/policy";
import express from "express";
import type { AddressInfo } from "node:net";
import { PERMISSION_KEY } from "@recd/shared";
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
  assert.equal(p.approverPhone, null);
  assert.equal(parseDigestPolicy({ CUSTOMER_WA_DIGEST_APPROVER_PHONE: " +910000000777 " }).approverPhone, "+910000000777");
  assert.equal(parseDigestPolicy({ CUSTOMER_WA_DIGEST_APPROVER_PHONE: "98765" }).approverPhone, null);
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
const PA = "+910000000777"; // approver
const ON = { CUSTOMER_WA_DIGEST_ENABLED: "true", CUSTOMER_WA_DIGEST_CUSTOMERS: CUST, CUSTOMER_WA_DIGEST_APPROVER_PHONE: PA };

function memoryDrafts(): DraftStore & { rows: DigestDraft[] } {
  const rows: DigestDraft[] = [];
  return {
    rows,
    async create(d) {
      const ex = rows.find((r) => r.customerId === d.customerId && r.day === d.day);
      if (ex) return { draft: { ...ex }, created: false };
      const r: DigestDraft = { ...d, recipients: d.recipients.map((x) => ({ ...x })), id: "d" + rows.length, status: "pending", decidedAt: null, decidedVia: null, decidedByUserId: null, createdAt: new Date() };
      rows.push(r);
      return { draft: { ...r }, created: true };
    },
    findById: async (id) => { const r = rows.find((x) => x.id === id); return r ? { ...r } : null; },
    findByCode: async (day, code) => { const r = rows.find((x) => x.day === day && x.code === code); return r ? { ...r } : null; },
    findApproved: async (c, day) => { const r = rows.find((x) => x.customerId === c && x.day === day && x.status === "approved"); return r ? { ...r } : null; },
    listRecent: async () => [...rows].reverse(),
    async setRecipients(id, rec) { const r = rows.find((x) => x.id === id); if (!r || r.status !== "pending") return false; r.recipients = rec; return true; },
    async decide(id, status, meta) { const r = rows.find((x) => x.id === id); if (!r || r.status !== "pending") return false; Object.assign(r, { status, decidedAt: meta.at, decidedVia: meta.via, decidedByUserId: meta.userId }); return true; },
  };
}

function world(opts: { env?: Record<string, string>; users?: U[]; now?: Date } = {}) {
  const env: Record<string, string | undefined> = opts.env ?? { ...ON };
  const users = opts.users ?? [cu("admin", P1, null), cu("blr", P2, "locBLR"), cu("mlr", P3, "locMLR"), cu("tester", PT, null, { customerId: "other" })];
  let now = opts.now ?? RUN;
  const rows: OutboxRow[] = [];
  const inbound: InboundRow[] = [];
  const drafts = memoryDrafts();
  // The approver: a Super Admin with an enabled sender mapping on PA. Plus an ordinary staff mapping on P2.
  const mappings: MappingRow[] = [
    { id: "mA", userId: "boss", phoneE164: PA, lid: null, enabled: true, aiPaused: false },
    { id: "mS", userId: "staff", phoneE164: "+910000000555", lid: null, enabled: true, aiPaused: false },
  ];
  const staff: Record<string, WaUserContext> = {
    boss: { userId: "boss", roleKey: "super_admin", isActive: true, vendorBlocked: false, permissions: new Set() },
    staff: { userId: "staff", roleKey: "management", isActive: true, vendorBlocked: false, permissions: new Set() },
  };
  const senders = {
    findByPhone: async (p: string) => mappings.filter((m) => m.phoneE164 === p),
    findByLid: async () => [],
    findById: async (id: string) => mappings.find((m) => m.id === id) ?? null,
    loadUser: async (id: string) => staff[id] ?? null,
  };
  const loadUser: OtpUserLoader = async (id) => {
    const u = users.find((x) => x.id === id);
    return u ? { isActive: u.isActive, roleKey: u.roleKey, customerId: u.customerId, phoneE164: fakeNormalise(u.phone ?? "") } : null;
  };
  const insert = async (row: NewOutbox) => { if (!rows.some((r) => r.inboundId === row.inboundId)) rows.push({ ...row, id: "o" + rows.length, status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null }); };
  const policy = () => parseDigestPolicy(env);
  let codes = 0;
  const run = createDigestRunner({
    policy, loadCustomer: async (id) => (id === CUST ? data() : null),
    portalUsers: async (c) => users.filter((u) => u.customerId === c && u.isActive && u.roleKey === "customer").map((u) => ({ id: u.id, name: "User " + u.id, locationId: u.locationId, locationName: u.locationId })),
    loadUser,
    approver: async (phone) => {
      const m = mappings.find((x) => x.phoneE164 === phone);
      const u = m ? staff[m.userId] : null;
      return m && u && m.enabled && !m.aiPaused && u.isActive && u.roleKey === "super_admin" ? { mappingId: m.id, phoneE164: m.phoneE164 } : null;
    },
    drafts, insert, portalBase: "https://portal.zanf.org", trackerBase: "https://app.zanf.org", newCode: () => ["K7QD", "M3XP", "R9TB"][codes++ % 3], now: () => now,
  });
  const approval = createApprovalService({ drafts, policy, insert, now: () => now });
  let aiTurns = 0;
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
    async insertOutboxIfAbsent(row: NewOutbox) { await insert(row); },
    async findInboundDecision() { return null; },
    async insertInbound(r: any) {
      const ex = inbound.find((x) => x.waMessageId === r.waMessageId);
      if (ex) return { row: ex, created: false };
      const row = { ...r, id: "in" + inbound.length, attempts: 0, leaseUntil: null, leaseToken: null, createdAt: now } as InboundRow;
      inbound.push(row);
      return { row, created: true };
    },
  } as unknown as WaBridgeStore;
  const bridge = createBridgeService({
    store, senders, otpUser: loadUser, digestPolicy: policy, digestDrafts: drafts, digestApproval: approval,
    openTurn: async (id) => {
      const m = mappings.find((x) => x.phoneE164 === id.phoneE164);
      const u = m ? staff[m.userId] : null;
      return m && u ? { ok: true, decision: { mapping: m, user: u, group: "staff" as never }, turn: {} as never } : { ok: false, reason: "unknown" };
    },
    runTurn: async () => { aiTurns++; return {} as never; }, buildSystemPrompt: async () => "",
    sanitizeReply: (s) => s, sanitizeHistory: () => [], newDeadline: () => ({}) as never, now: () => now, newToken: () => "t",
  });
  const say = (phone: string, text: string, id = "w" + Math.random()) =>
    bridge.ingest("k1", { messageId: id, senderJid: phone.slice(1) + "@s.whatsapp.net", chatJid: phone.slice(1) + "@s.whatsapp.net", timestamp: Math.floor(now.getTime() / 1000), text });
  const customerRows = () => rows.filter((r) => r.waGroup === DIGEST_GROUP);
  const approvalRows = () => rows.filter((r) => r.waGroup === APPROVAL_GROUP);
  return { env, users, rows, inbound, drafts, mappings, staff, senders, run, approval, bridge, loadUser, policy, say, customerRows, approvalRows, aiTurns: () => aiTurns, setNow: (d: Date) => { now = d; } };
}

test("off by default: nothing drafted or queued", async () => {
  const w = world({ env: {} });
  const r = await w.run();
  assert.equal(r.queued, 0);
  assert.equal(w.rows.length + w.drafts.rows.length, 0);
});

test("enabled but customer not listed: nothing drafted", async () => {
  const w = world({ env: { ...ON, CUSTOMER_WA_DIGEST_CUSTOMERS: "someoneElse" } });
  assert.equal((await w.run()).drafts, 0);
});

test("no approver number, or the number is not an active Super Admin's enabled mapping: nothing drafted", async () => {
  const w = world({ env: { CUSTOMER_WA_DIGEST_ENABLED: "true", CUSTOMER_WA_DIGEST_CUSTOMERS: CUST } });
  assert.equal((await w.run()).noApprover, true);
  assert.equal(w.rows.length + w.drafts.rows.length, 0);
  const w2 = world({ env: { ...ON, CUSTOMER_WA_DIGEST_APPROVER_PHONE: "+910000000555" } }); // management, not super admin
  assert.equal((await w2.run()).noApprover, true);
  const w3 = world();
  w3.mappings[0].enabled = false;
  assert.equal((await w3.run()).noApprover, true);
  assert.equal(w3.rows.length, 0);
});

test("the run drafts one summary per customer and asks the approver; no customer message is queued", async () => {
  const w = world();
  const r = await w.run();
  assert.equal(r.drafts, 1, JSON.stringify(r));
  assert.equal(w.customerRows().length, 0);
  const d = w.drafts.rows[0];
  assert.deepEqual(d.recipients.map((x) => x.phoneE164).sort(), [P1, P2]); // Mangalore user had no change
  assert.equal(d.recipients.find((x) => x.userId === "blr")!.scope, "locBLR");
  assert.equal(d.expiresAt.toISOString(), sendWindowEnd(RUN).toISOString());
  const [ask] = w.approvalRows();
  assert.equal(ask.recipientPhone, PA);
  assert.equal(ask.inboundId, "digapr:" + d.id);
  assert.ok(isApprovalRow(ask));
  assert.match(ask.text!, /Reply YES K7QD to send it, or SKIP K7QD/);
  assert.match(ask.text!, /HSBC Bank/);
  assert.match(ask.text!, /app\.zanf\.org\/settings\/whatsapp-digests/);
  await w.run();
  assert.equal(w.drafts.rows.length, 1, "one draft per customer per day");
  assert.equal(w.approvalRows().length, 1);
});

test("test mode: the draft lists only the test users", async () => {
  const w = world({ env: { ...ON, CUSTOMER_WA_DIGEST_TEST_USERS: "tester" } });
  const r = await w.run();
  assert.equal(r.testMode, true);
  const d = w.drafts.rows[0];
  assert.deepEqual(d.recipients.map((x) => x.phoneE164), [PT]);
  assert.match(d.recipients[0].text, /^\[TEST\] /);
});

test("outside 09:00-20:00 IST the run drafts nothing", async () => {
  const w = world({ now: new Date("2026-12-11T16:00:00Z") }); // 21:30 IST
  assert.equal((await w.run()).drafts, 0);
});

test("dry run returns previews and saves nothing", async () => {
  const w = world({ env: {} });
  const r = await w.run({ dryRun: true, customerIds: [CUST] });
  assert.equal(w.rows.length + w.drafts.rows.length, 0);
  assert.equal(r.previews!.length, 2);
});

test("commands: only YES/SKIP plus a valid 4-character code", () => {
  assert.deepEqual(parseApprovalCommand(" yes k7qd "), { action: "approve", code: "K7QD" });
  assert.deepEqual(parseApprovalCommand("SKIP M3XP."), { action: "skip", code: "M3XP" });
  for (const t of ["yes", "yes please K7QD", "ok K7QD", "YES K7QD0", "YES K1QD", "send it"]) assert.equal(parseApprovalCommand(t), null, t);
});

test("YES from the approver queues each recipient's exact text; never reaches the AI; answered once", async () => {
  const w = world();
  await w.run();
  const d = w.drafts.rows[0];
  const r = await w.say(PA, "Yes K7QD", "msg1");
  assert.deepEqual(r, { decision: "accept", jobId: null });
  assert.equal(w.aiTurns(), 0);
  assert.equal(w.inbound[0].status, "done");
  assert.equal(w.drafts.rows[0].status, "approved");
  assert.equal(w.drafts.rows[0].decidedVia, "whatsapp");
  assert.deepEqual(w.customerRows().map((x) => [x.recipientPhone, x.text]).sort(), d.recipients.map((x) => [x.phoneE164, x.text]).sort());
  const acks = w.approvalRows().filter((x) => x.inboundId.startsWith("digack:"));
  assert.equal(acks.length, 1);
  assert.match(acks[0].text!, /^Sent\. ACME SALES PVT LTD's update is going to 2 people\./);
  // Same WhatsApp message delivered again: not decided twice.
  await w.say(PA, "Yes K7QD", "msg1");
  assert.equal(w.approvalRows().filter((x) => x.inboundId.startsWith("digack:")).length, 1);
  // A second YES: already approved, nothing new queued.
  await w.say(PA, "YES K7QD", "msg2");
  assert.equal(w.customerRows().length, 2);
  assert.match(w.approvalRows().at(-1)!.text!, /already approved/);
});

test("SKIP sends nothing; a wrong code sends nothing; after 20:00 YES is refused", async () => {
  const w = world();
  await w.run();
  await w.say(PA, "YES AAAA");
  assert.equal(w.customerRows().length, 0);
  assert.match(w.approvalRows().at(-1)!.text!, /couldn't find a summary with code AAAA/);
  await w.say(PA, "skip k7qd");
  assert.equal(w.drafts.rows[0].status, "skipped");
  assert.equal(w.customerRows().length, 0);

  const w2 = world();
  await w2.run();
  w2.setNow(new Date("2026-12-11T14:31:00Z")); // 20:01 IST
  await w2.say(PA, "YES K7QD");
  assert.equal(w2.drafts.rows[0].status, "pending");
  assert.equal(w2.customerRows().length, 0);
  assert.match(w2.approvalRows().at(-1)!.text!, /expired/);
});

test("YES from anyone but the approver is an ordinary message and decides nothing", async () => {
  const w = world();
  await w.run();
  await w.say("+910000000555", "YES K7QD");
  assert.equal(w.drafts.rows[0].status, "pending");
  assert.equal(w.inbound[0].status, "received", "goes to the normal AI queue");
  assert.equal(w.customerRows().length, 0);
});

test("switching the summary off before the YES: nothing is sent", async () => {
  const w = world();
  await w.run();
  w.env.CUSTOMER_WA_DIGEST_CUSTOMERS = "";
  await w.say(PA, "YES K7QD");
  assert.equal(w.customerRows().length, 0);
  assert.match(w.approvalRows().at(-1)!.text!, /switched off/);
});

test("tracker edit changes what is sent; edits refused once decided or with empty text", async () => {
  const w = world();
  await w.run();
  const d = w.drafts.rows[0];
  assert.deepEqual(await w.approval.edit(d.id, [{ userId: "blr", text: "  " }]), { ok: false, reason: "invalid" });
  const e = await w.approval.edit(d.id, [{ userId: "blr", text: "Edited update" }]);
  assert.equal(e.ok, true);
  const r = await w.approval.decide(d.id, "approve", { via: "tracker", userId: "boss" });
  assert.deepEqual(r, { ok: true, status: "approved", queued: 2 });
  assert.equal(w.customerRows().find((x) => x.recipientPhone === P2)!.text, "Edited update");
  assert.deepEqual(await w.approval.edit(d.id, [{ userId: "blr", text: "late" }]), { ok: false, reason: "already_decided" });
});

test("bridge: customer rows go out only while an approved draft lists the same user, number and text", async () => {
  const w = world();
  await w.run();
  assert.equal(w.customerRows().length, 0);
  await w.say(PA, "YES K7QD");
  const row = w.customerRows()[0];
  const deps = { policy: w.policy, loadUser: w.loadUser, drafts: w.drafts };
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: RUN }), true);
  assert.equal(await reauthorizeDigestRow({ ...row, text: row.text + " extra" }, { ...deps, now: RUN }), false);
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: new Date("2026-12-11T14:31:00Z") }), false);
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: new Date("2026-12-12T05:00:00Z") }), false);
  assert.equal(await reauthorizeDigestRow({ ...row, recipientPhone: P3 }, { ...deps, now: RUN }), false);
  w.drafts.rows[0].status = "skipped";
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: RUN }), false);
  w.drafts.rows[0].status = "approved";
  const u = w.users.find((x) => x.id === row.mappingId.slice(7))!;
  u.isActive = false;
  assert.equal(await reauthorizeDigestRow(row, { ...deps, now: RUN }), false);
});

test("bridge: a customer row with no approved draft is discarded at poll", async () => {
  const w = world();
  await w.run();
  w.rows.push({ id: "forged", inboundId: "digest:" + CUST + ":admin:20261211", mappingId: "digest:admin", waGroup: DIGEST_GROUP, recipientPhone: P1, recipientLid: null, text: "hi", status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null, expiresAt: new Date(RUN.getTime() + 3600_000) });
  const polled = await w.bridge.poll("k1", 10);
  assert.deepEqual(polled.items.map((x) => x.outboxId), ["o0"], "only the approval request goes out");
  assert.equal(w.rows.find((r) => r.id === "forged")!.status, "discarded");
});

test("bridge: the approval request goes out while pending, and is discarded once decided or if the approver changes", async () => {
  const w = world();
  await w.run();
  const ask = w.approvalRows()[0];
  const deps = { policy: w.policy, findMapping: w.senders.findById, loadUser: w.senders.loadUser, drafts: w.drafts };
  assert.equal(await reauthorizeApprovalRow(ask, { ...deps, now: RUN }), true);
  assert.equal(await reauthorizeApprovalRow(ask, { ...deps, now: new Date("2026-12-11T14:31:00Z") }), false);
  assert.equal(await reauthorizeApprovalRow({ ...ask, recipientPhone: P1 }, { ...deps, now: RUN }), false);
  w.env.CUSTOMER_WA_DIGEST_APPROVER_PHONE = "+910000000555";
  assert.equal(await reauthorizeApprovalRow(ask, { ...deps, now: RUN }), false);
  w.env.CUSTOMER_WA_DIGEST_APPROVER_PHONE = PA;
  w.staff.boss.isActive = false;
  assert.equal(await reauthorizeApprovalRow(ask, { ...deps, now: RUN }), false);
  w.staff.boss.isActive = true;
  w.drafts.rows[0].status = "skipped";
  assert.equal(await reauthorizeApprovalRow(ask, { ...deps, now: RUN }), false);
});

test("bridge: approved summary goes through poll and claim; switching off discards queued rows", async () => {
  const w = world();
  await w.run();
  await w.say(PA, "YES K7QD");
  const polled = await w.bridge.poll("k1", 10);
  const customerIds = new Set(w.customerRows().map((r) => r.id));
  const forCustomers = polled.items.filter((x) => customerIds.has(x.outboxId));
  assert.equal(forCustomers.length, 2);
  assert.equal((await w.bridge.claim("k1", forCustomers[0].outboxId)).status, 200);

  const w2 = world();
  await w2.run();
  await w2.say(PA, "YES K7QD");
  w2.env.CUSTOMER_WA_DIGEST_ENABLED = "false";
  assert.equal((await w2.bridge.poll("k1", 10)).items.length, 0);
  assert.ok(w2.rows.every((r) => r.status === "discarded" && r.text === null));
});

test("half-marked summary or approval rows never take the normal reply path", async () => {
  const w = world({ env: {} });
  const base = { mappingId: "m1", recipientPhone: P1, recipientLid: null, text: "hi", status: "pending" as const, leasedKeyId: null, leaseUntil: null, sendBy: null, expiresAt: new Date(RUN.getTime() + 3600_000) };
  w.rows.push({ ...base, id: "x1", inboundId: "digest:bad", waGroup: "customer" });
  w.rows.push({ ...base, id: "x2", inboundId: "digapr:bad", waGroup: "staff" });
  w.rows.push({ ...base, id: "x3", inboundId: "in9", waGroup: APPROVAL_GROUP });
  assert.equal((await w.bridge.poll("k1", 5)).items.length, 0);
  assert.ok(w.rows.every((r) => r.status === "discarded"));
});

test("approval text names each recipient and the deadline", () => {
  const t = buildApprovalText({ customerName: "ACME", code: "K7QD", expiresAt: sendWindowEnd(RUN), recipients: [
    { userId: "a", name: "Asha", scope: "all sites", phoneE164: P1, text: "long text here" },
    { userId: "b", name: "Bala", scope: "Mangalore", phoneE164: P2, text: "short" },
  ] }, "https://app.zanf.org/");
  assert.match(t, /ACME - 2 people\n\n- Asha \(all sites\)\n- Bala \(Mangalore\)/);
  assert.match(t, /Message:\nlong text here/);
  assert.match(t, /by 8:00 pm\.$/i);
});

test("tracker routes: Super Admin only; list masks numbers; approve, skip and edit map to the right answers", async () => {
  const w = world();
  await w.run();
  const app = express();
  app.use(express.json());
  const fakeAuth: express.RequestHandler = (req, res, next) => {
    const role = req.header("x-role");
    if (!role) return void res.status(401).json({ error: "no" });
    (req as unknown as { auth: unknown }).auth = { userId: "u-" + role, roleKey: role, permissions: new Set(role === "super_admin" ? [PERMISSION_KEY.MANAGE_SETTINGS] : []) };
    next();
  };
  app.use("/whatsapp/digests", createCustomerWaDigestDraftsRouter({ drafts: w.drafts, approval: w.approval, sinceDay: () => "20261201", authenticate: fakeAuth, now: () => RUN }));
  const server = app.listen(0);
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/whatsapp/digests";
  const call = (method: string, path: string, role: string, body?: unknown) =>
    fetch(base + path, { method, headers: { "x-role": role, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  try {
    assert.equal((await call("GET", "/drafts", "owner_admin")).status, 403);
    const list = await (await call("GET", "/drafts", "super_admin")).json() as { drafts: { id: string; status: string; recipients: { phone: string }[] }[] };
    assert.equal(list.drafts[0].status, "pending");
    assert.ok(list.drafts[0].recipients.every((r) => r.phone.startsWith("•••• ") && !r.phone.includes("+91")));
    const id = list.drafts[0].id;
    assert.equal((await call("PATCH", "/drafts/" + id, "super_admin", { recipients: [{ userId: "admin", text: "" }] })).status, 400);
    assert.equal((await call("PATCH", "/drafts/" + id, "super_admin", { recipients: [{ userId: "admin", text: "New words" }] })).status, 200);
    assert.equal((await call("POST", "/drafts/" + id + "/approve", "owner_admin")).status, 403);
    const ok = await call("POST", "/drafts/" + id + "/approve", "super_admin");
    assert.equal(ok.status, 200);
    assert.equal(w.drafts.rows[0].decidedVia, "tracker");
    assert.equal(w.customerRows().find((r) => r.recipientPhone === P1)!.text, "New words");
    assert.equal((await call("POST", "/drafts/" + id + "/skip", "super_admin")).status, 409);
    assert.equal((await call("POST", "/drafts/nope/approve", "super_admin")).status, 404);
  } finally {
    server.close();
  }
});
