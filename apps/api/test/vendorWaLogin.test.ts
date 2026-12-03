import "./_testEnv";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import express, { type RequestHandler } from "express";
import type { AddressInfo } from "node:net";
import { createVendorWaLoginRouter, WA_SENT_MESSAGE } from "../src/routes/vendorWaLogin";
import { createVendorWaOtpQueue, createWaOtpQueue, vendorWaOtpText, GLOBAL_MAX, PER_PHONE_MAX, type WaOtpStore } from "../src/services/portalWaOtp";
import { createBridgeService, type BridgeDeps, type NewOutbox, type OutboxRow, type OtpUserLoader, type WaBridgeStore } from "../src/services/whatsappBridge";
import { parseVendorWaPolicy, vendorWaAllowed } from "../src/services/vendorWaPolicy";
import { isVendorAccessBlocked } from "../src/lib/authPolicy";
import { rateLimit } from "../src/middleware/rateLimit";
import { verifyToken } from "../src/lib/jwt";
import { fakeNormalise } from "./_fakeWaPhone";

const P1 = "+910000000001";
const SENT = { ok: true, message: WA_SENT_MESSAGE };

function user(id: string, over: Record<string, unknown> = {}) {
  return {
    id, name: "TEST " + id, email: id + "@example.test", phone: null as string | null, isActive: true,
    customerId: null as string | null, vendorId: "vA" as string | null, role: { key: "erection_engineer" },
    vendor: { status: "approved" } as { status: string } | null, ...over,
  };
}
const outsider = (id: string, over: Record<string, unknown>) => user(id, { vendorId: null, vendor: null, ...over });

/** Router + real vendor queue + real bridge over in-memory fakes. */
async function world(t: TestContext, opts: { env?: Record<string, string>; limiter?: RequestHandler; users?: ReturnType<typeof user>[] } = {}) {
  const env: Record<string, string> = opts.env ?? { VENDOR_WHATSAPP_ENABLED: "true" };
  const users = opts.users ?? [user("alpha", { phone: P1 }), user("beta", { phone: "+910000000002", vendorId: "vB" })];
  const rows: (OutboxRow & { createdAt: Date })[] = [];
  const codes: any[] = [];
  let n = 0;

  const matches = (c: any, w: any) =>
    (w.id === undefined || c.id === w.id) && (w.userId === undefined || c.userId === w.userId) && (w.code === undefined || c.code === w.code) &&
    (w.consumedAt === undefined || c.consumedAt === w.consumedAt) && (!w.expiresAt || c.expiresAt > w.expiresAt.gt) &&
    (!w.failedAttempts || c.failedAttempts < w.failedAttempts.lt);
  const db = {
    user: {
      findUnique: async ({ where }: any) => users.find((u) => u.email === where.email) ?? null,
      findMany: async () => users.filter((u) => u.phone !== null),
    },
    otpCode: {
      create: async ({ data }: any) => { const c = { id: "c" + ++n, consumedAt: null, failedAttempts: 0, createdAt: new Date(), ...data }; codes.push(c); return c; },
      findFirst: async ({ where }: any) => [...codes].reverse().find((c) => matches(c, where)) ?? null,
      updateMany: async ({ where, data }: any) => {
        const hit = codes.filter((c) => matches(c, where));
        for (const c of hit) {
          if (data.consumedAt) c.consumedAt = data.consumedAt;
          if (data.failedAttempts) c.failedAttempts += data.failedAttempts.increment;
        }
        return { count: hit.length };
      },
    },
  };
  const loadUser: OtpUserLoader = async (id) => {
    const u = users.find((x) => x.id === id);
    return u ? { isActive: u.isActive, roleKey: u.role.key, customerId: u.customerId, phoneE164: fakeNormalise(u.phone ?? ""), vendorId: u.vendorId, vendorBlocked: isVendorAccessBlocked(u) } : null;
  };
  const store = {
    async countOtp(since: Date, phone?: string) { return rows.filter((r) => r.waGroup === "otp" && r.createdAt > since && (!phone || r.recipientPhone === phone)).length; },
    async insert(row: NewOutbox) { if (!rows.some((r) => r.inboundId === row.inboundId)) rows.push({ ...row, id: "o" + rows.length, status: "pending", leasedKeyId: null, leaseUntil: null, sendBy: null, createdAt: new Date() }); },
    async getOutbox(id: string) { return rows.find((r) => r.id === id) ?? null; },
    async updateOutboxIf(id: string, g: any, patch: any) { const r = rows.find((x) => x.id === id); if (!r || !g.statusIn.includes(r.status)) return false; Object.assign(r, patch); return true; },
    async expireOutbox() {},
    async leaseOutbox(keyId: string, now: Date, leaseMs: number) {
      const out = rows.filter((r) => r.status === "pending" && r.expiresAt > now);
      for (const r of out) Object.assign(r, { status: "leased", leasedKeyId: keyId, leaseUntil: new Date(now.getTime() + leaseMs) });
      return out.map((r) => ({ ...r }));
    },
    async listStaleJobs() { return []; },
  } as unknown as WaOtpStore & WaBridgeStore;

  const policy = () => parseVendorWaPolicy(env, fakeNormalise);
  const allowed = (p: string) => vendorWaAllowed(policy(), p);
  const queue = createVendorWaOtpQueue({ store, loadUser, allowed, key: () => "test-key" });
  const bridge = (over: Partial<BridgeDeps> = {}) => createBridgeService({
    store, senders: {} as never, otpUser: loadUser, vendorWaAllowed: allowed, openTurn: async () => ({ ok: false, reason: "x" }),
    runTurn: async () => ({}) as never, buildSystemPrompt: async () => "", sanitizeReply: (s) => s, sanitizeHistory: () => [],
    newDeadline: () => ({}) as never, now: () => new Date(), newToken: () => "t", ...over,
  });

  const app = express();
  app.use(express.json());
  app.use("/auth", createVendorWaLoginRouter({ db, limiter: opts.limiter ?? ((_req, _res, next) => next()), normalise: fakeNormalise, policy, queue }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + "/auth/wa-otp/" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
  return {
    env, users, rows, codes, store, loadUser, bridge, post,
    request: (body: unknown) => post("request", body),
    verify: (body: unknown) => post("verify", body),
    lastCode: (userId: string) => [...codes].reverse().find((c) => c.userId === userId)!.code as string,
  };
}

/** Captures everything written to the console for the length of a test. */
function captureLogs(t: TestContext): string[] {
  const seen: string[] = [];
  for (const k of ["log", "error", "warn", "info", "debug"] as const) t.mock.method(console, k, (...a: unknown[]) => void seen.push(a.map(String).join(" ")));
  return seen;
}

test("an eligible vendor: one row to the stored number, 10 minute text and expiry, nothing secret in the response or logs", async (t) => {
  const logs = captureLogs(t);
  for (const body of [{ phone: "0000000001" }, { email: " Alpha@Example.test " }]) {
    const w = await world(t);
    const r = await w.request(body);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, SENT);
    assert.equal(w.rows.length, 1);
    const row = w.rows[0];
    assert.equal(row.recipientPhone, P1);
    assert.equal(row.recipientLid, null);
    assert.equal(row.mappingId, "otp:alpha");
    assert.equal(row.waGroup, "otp");
    assert.equal(row.text, vendorWaOtpText(w.lastCode("alpha")));
    assert.match(row.text!, /expires in 10 minutes/);
    assert.equal(row.expiresAt.getTime(), w.codes[0].expiresAt.getTime());
    assert.ok(Math.abs(row.expiresAt.getTime() - Date.now() - 10 * 60_000) < 5_000);
    assert.ok(!r.text.includes(w.lastCode("alpha")) && !r.text.includes("devCode"));
  }
  assert.deepEqual(logs, []);
});

test("everyone else gets the identical response, with nothing queued and no code minted", async (t) => {
  const logs = captureLogs(t);
  const cases: [string, ReturnType<typeof user>[], unknown][] = [
    ["customer by phone", [outsider("cu", { phone: P1, customerId: "k1", role: { key: "customer" } })], { phone: P1 }],
    ["customer by e-mail", [outsider("cu", { phone: P1, customerId: "k1", role: { key: "customer" } })], { email: "cu@example.test" }],
    ["staff by phone", [outsider("st", { phone: P1, role: { key: "management" } })], { phone: P1 }],
    ["staff by e-mail", [outsider("st", { phone: P1, role: { key: "management" } })], { email: "st@example.test" }],
    ["staff with a stray vendorId", [user("sv", { phone: P1, role: { key: "management" } })], { email: "sv@example.test" }],
    ["inactive", [user("in", { phone: P1, isActive: false })], { phone: P1 }],
    ["inactive by e-mail", [user("in", { phone: P1, isActive: false })], { email: "in@example.test" }],
    ["pending vendor", [user("pe", { phone: P1, vendor: { status: "pending" } })], { phone: P1 }],
    ["rejected vendor", [user("re", { phone: P1, vendor: { status: "rejected" } })], { email: "re@example.test" }],
    ["unknown number", [user("alpha", { phone: P1 })], { phone: "+910000000009" }],
    ["unknown e-mail", [user("alpha", { phone: P1 })], { email: "nobody@example.test" }],
    ["number also on a customer", [user("alpha", { phone: P1 }), outsider("cu", { phone: "0000000001", customerId: "k1", role: { key: "customer" } })], { phone: P1 }],
    ["no phone on the record", [user("np")], { email: "np@example.test" }],
    ["not a mobile number", [user("alpha", { phone: P1 })], { phone: "12345" }],
  ];
  for (const [name, users, body] of cases) {
    const w = await world(t, { users });
    const r = await w.request(body);
    assert.equal(r.status, 200, name);
    assert.deepEqual(r.body, SENT, name);
    assert.equal(w.rows.length, 0, name);
    assert.equal(w.codes.length, 0, name);
  }
  assert.deepEqual(logs, []);
});

test("a number shared by two active vendor users is not guessed at, for request or verify; e-mail still works", async (t) => {
  const w = await world(t, { users: [user("one", { phone: "+910000000003" }), user("two", { phone: "0000000003", vendorId: "vB" })] });
  assert.deepEqual((await w.request({ phone: "+910000000003" })).body, SENT);
  assert.equal(w.rows.length, 0);
  assert.equal(w.codes.length, 0);
  await w.request({ email: "two@example.test" });
  assert.equal(w.rows[0].mappingId, "otp:two");
  const code = w.lastCode("two");
  assert.equal((await w.verify({ phone: "+910000000003", code })).status, 401);
  assert.equal((await w.verify({ email: "two@example.test", code })).status, 200);

  const one = await world(t, { users: [user("one", { phone: "+910000000003" }), user("old", { phone: "0000000003", isActive: false })] });
  await one.request({ phone: "+910000000003" });
  assert.equal(one.rows.length, 1, "an inactive second holder does not make it ambiguous");
});

test("the request cannot choose who is messaged or what is said", async (t) => {
  const w = await world(t);
  for (const bad of [
    {}, { phone: P1, email: "alpha@example.test" }, { email: "alpha@example.test", recipient: "+910000000009" },
    { phone: P1, userId: "beta" }, { phone: P1, text: "hello" }, { phone: "" }, { phone: "0".repeat(41) }, { email: "nope" },
  ]) assert.equal((await w.request(bad)).status, 400, JSON.stringify(bad));
  assert.equal(w.rows.length, 0);
  await w.request({ phone: "+91 00000-00001" });
  assert.equal(w.rows[0].recipientPhone, P1, "the stored number, not the typed text");
});

test("switch and allow-list: off by default, only listed numbers, kill switch; unlisted leaves no trace", async (t) => {
  const logs = captureLogs(t);
  for (const [env, queued] of [
    [{}, 0],
    [{ VENDOR_WHATSAPP_ALLOWLIST: P1 }, 1],
    [{ VENDOR_WHATSAPP_ALLOWLIST: "+910000000009" }, 0],
    [{ VENDOR_WHATSAPP_ENABLED: "true", VENDOR_WHATSAPP_ALLOWLIST: "+910000000009" }, 0],
    [{ VENDOR_WHATSAPP_ENABLED: "false", VENDOR_WHATSAPP_ALLOWLIST: P1 }, 0],
    [{ VENDOR_WHATSAPP_ENABLED: "true" }, 1],
  ] as [Record<string, string>, number][]) {
    const w = await world(t, { env });
    assert.deepEqual((await w.request({ phone: P1 })).body, SENT);
    assert.equal(w.rows.length, queued, JSON.stringify(env));
    assert.equal(w.codes.length, queued, JSON.stringify(env));
  }
  assert.deepEqual(logs, []);
});

test("poll and claim deliver a vendor code that is still allowed", async (t) => {
  const w = await world(t);
  await w.request({ phone: P1 });
  const b = w.bridge();
  const p = await b.poll("bridge", 5);
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].recipient.jid, "910000000001@s.whatsapp.net");
  const c = await b.claim("bridge", p.items[0].outboxId);
  assert.equal(c.status, 200);
  assert.equal((c as { text: string }).text, vendorWaOtpText(w.lastCode("alpha")));
});

type World = Awaited<ReturnType<typeof world>>;
const changes: [string, (w: World) => void][] = [
  ["removed from the allow-list", (w) => { w.env.VENDOR_WHATSAPP_ALLOWLIST = "+910000000009"; }],
  ["switched off", (w) => { w.env.VENDOR_WHATSAPP_ENABLED = "false"; }],
  ["vendor blocked", (w) => { w.users[0].vendor = { status: "rejected" }; }],
  ["deactivated", (w) => { w.users[0].isActive = false; }],
  ["number changed", (w) => { w.users[0].phone = "+910000000009"; }],
  ["role changed", (w) => { w.users[0].role = { key: "management" }; }],
  ["no longer a vendor user", (w) => { w.users[0].vendorId = null; }],
  ["became a customer login", (w) => { w.users[0].customerId = "k1"; }],
];

test("claim re-checks: a change after the code was queued discards it and clears the text", async (t) => {
  for (const [name, change] of changes) {
    const w = await world(t);
    await w.request({ phone: P1 });
    const b = w.bridge();
    const { items } = await b.poll("bridge", 5);
    assert.equal(items.length, 1, name);
    change(w);
    assert.deepEqual(await b.claim("bridge", items[0].outboxId), { status: 410 }, name);
    assert.equal(w.rows[0].status, "discarded", name);
    assert.equal(w.rows[0].text, null, name);
  }
});

test("poll re-checks too, and a bridge without the vendor policy or loader fails closed", async (t) => {
  const w = await world(t);
  await w.request({ phone: P1 });
  w.env.VENDOR_WHATSAPP_ENABLED = "false";
  assert.equal((await w.bridge().poll("bridge", 5)).items.length, 0);
  assert.equal(w.rows[0].text, null);

  for (const over of [{ vendorWaAllowed: undefined }, { otpUser: undefined }] as Partial<BridgeDeps>[]) {
    const x = await world(t);
    await x.request({ phone: P1 });
    assert.equal((await x.bridge(over).poll("bridge", 5)).items.length, 0);
    assert.equal(x.rows[0].status, "discarded");
  }
});

test("per-number limit: the next code is not queued and does not stay live; the response is unchanged", async (t) => {
  const w = await world(t);
  for (let i = 0; i < PER_PHONE_MAX; i++) await w.request({ phone: P1 });
  assert.equal(w.rows.length, PER_PHONE_MAX);
  assert.deepEqual((await w.request({ email: "alpha@example.test" })).body, SENT);
  assert.equal(w.rows.length, PER_PHONE_MAX);
  const last = w.codes[w.codes.length - 1];
  assert.notEqual(last.consumedAt, null);
  assert.equal((await w.verify({ phone: P1, code: last.code })).status, w.codes.slice(0, -1).some((c) => c.code === last.code) ? 200 : 401);
  await w.request({ phone: "+910000000002" });
  assert.equal(w.rows.length, PER_PHONE_MAX + 1, "another number is not affected");
});

test("the global hourly limit counts customer and vendor codes together", async (t) => {
  const w = await world(t);
  for (let i = 0; i < GLOBAL_MAX - 1; i++) await w.store.insert({ inboundId: "otp:cust" + i, mappingId: "otp:c" + i, waGroup: "otp", recipientPhone: "+910000000008", recipientLid: null, text: null, expiresAt: new Date() });
  await w.request({ phone: P1 });
  assert.equal(w.rows.length, GLOBAL_MAX);
  assert.deepEqual((await w.request({ phone: "+910000000002" })).body, SENT);
  assert.equal(w.rows.length, GLOBAL_MAX);
  assert.notEqual(w.codes[1].consumedAt, null);
});

test("a queue failure gives the same response, kills the code and logs only the error name", async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  w.store.insert = async () => { throw new TypeError("boom " + P1 + " " + w.codes[0].code); };
  assert.deepEqual((await w.request({ phone: P1 })).body, SENT);
  assert.notEqual(w.codes[0].consumedAt, null);
  assert.deepEqual(logs, ["vendor WhatsApp code request failed TypeError"]);
});

test("verify: token shape, one use, and it works whatever the send policy says", async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  await w.request({ phone: P1 });
  const code = w.lastCode("alpha");
  w.env.VENDOR_WHATSAPP_ENABLED = "false";
  const r = await w.verify({ phone: P1, code });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.user, { id: "alpha", name: "TEST alpha", role: "erection_engineer", customerId: null, vendorId: "vA" });
  const token = verifyToken(r.body.token);
  assert.equal(token.userId, "alpha");
  assert.equal(token.roleKey, "erection_engineer");
  assert.equal((await w.verify({ phone: P1, code })).status, 401, "reuse");
  assert.equal((await w.verify({ email: "alpha@example.test", code })).status, 401, "reuse by the other identifier");
  assert.deepEqual(logs, []);
});

const mint = (w: World, userId: string, code: string) =>
  w.codes.push({ id: "m" + w.codes.length, userId, code, consumedAt: null, failedAttempts: 0, expiresAt: new Date(Date.now() + 60_000) });

test("verify accepts a code from the e-mail channel, by phone or e-mail", async (t) => {
  const w = await world(t);
  mint(w, "alpha", "111111");
  assert.equal((await w.verify({ phone: P1, code: "111111" })).status, 200);
  mint(w, "alpha", "222222");
  assert.equal((await w.verify({ email: "alpha@example.test", code: "222222" })).status, 200);
});

test("verify: attempt cap, another user's code, expired code, bad shape", async (t) => {
  const w = await world(t);
  mint(w, "alpha", "111111");
  mint(w, "beta", "222222");
  assert.equal((await w.verify({ phone: P1, code: "222222" })).status, 401, "another user's code");
  for (let i = 0; i < 4; i++) assert.equal((await w.verify({ phone: P1, code: "000000" })).status, 401);
  assert.equal((await w.verify({ phone: P1, code: "111111" })).status, 401, "dead after 5 wrong guesses");
  assert.equal((await w.verify({ phone: "+910000000002", code: "222222" })).status, 200, "the other user is unaffected");
  mint(w, "beta", "333333");
  w.codes[w.codes.length - 1].expiresAt = new Date(Date.now() - 1);
  assert.equal((await w.verify({ phone: "+910000000002", code: "333333" })).status, 401, "expired");
  for (const bad of [{ phone: P1 }, { phone: P1, code: "12345" }, { code: "123456" }]) assert.equal((await w.verify(bad)).status, 400);
});

test("verify refuses customers, staff, blocked vendors and inactive users even with a live code", async (t) => {
  for (const u of [
    outsider("cu", { phone: P1, customerId: "k1", role: { key: "customer" } }),
    outsider("st", { phone: P1, role: { key: "management" } }),
    user("pe", { phone: P1, vendor: { status: "pending" } }),
    user("in", { phone: P1, isActive: false }),
  ]) {
    const w = await world(t, { users: [u] });
    mint(w, u.id, "111111");
    for (const ident of [{ phone: P1 }, { email: u.email }]) {
      const r = await w.verify({ ...ident, code: "111111" });
      assert.equal(r.status, 401, u.id);
      assert.deepEqual(r.body, { error: "Invalid or expired code" });
    }
  }
});

test("the per-IP sign-in limiter covers both routes", async (t) => {
  const w = await world(t, { limiter: rateLimit({ windowMs: 60_000, max: 2, keyPrefix: "t-vendor-wa" }) });
  assert.equal((await w.request({ phone: P1 })).status, 200);
  assert.equal((await w.verify({ phone: P1, code: "000000" })).status, 401);
  assert.equal((await w.request({ phone: P1 })).status, 429);
  assert.equal((await w.verify({ phone: P1, code: "000000" })).status, 429);
  assert.equal(w.rows.length, 1);
});

test("the customer-portal queue stays customer-only", async (t) => {
  const w = await world(t);
  const portal = createWaOtpQueue({ store: w.store, loadUser: w.loadUser, key: () => "test-key" });
  assert.deepEqual(await portal({ userId: "alpha", code: "123456" }), { queued: false, reason: "not_eligible" });
  assert.equal(w.rows.length, 0);
});
