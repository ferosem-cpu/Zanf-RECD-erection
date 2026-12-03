import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { consumeOtp, MAX_OTP_ATTEMPTS } from "../src/services/otpVerify";
import { replace, serveRouter } from "./_fakePrisma";

function store(code = "123456") {
  const rows = [{ id: "o1", userId: "u1", code, consumedAt: null as Date | null, expiresAt: new Date(Date.now() + 60_000), failedAttempts: 0 }];
  const match = (where: any) => rows.filter((r) =>
    (where.id === undefined || r.id === where.id) &&
    (where.userId === undefined || r.userId === where.userId) &&
    (where.code === undefined || r.code === where.code) &&
    (where.consumedAt !== null || r.consumedAt === null) &&
    (!where.expiresAt || r.expiresAt > where.expiresAt.gt) &&
    (!where.failedAttempts || r.failedAttempts < where.failedAttempts.lt));
  const otpCode = {
    findFirst: async ({ where }: any) => match(where)[0] ?? null,
    updateMany: async ({ where, data }: any) => {
      const hit = match(where);
      for (const r of hit) {
        if (data.consumedAt) r.consumedAt = data.consumedAt;
        if (data.failedAttempts) r.failedAttempts += data.failedAttempts.increment;
      }
      return { count: hit.length };
    },
  };
  return { rows, db: { otpCode } };
}

test("a right code works once", async () => {
  const { db } = store();
  assert.equal(await consumeOtp(db, "u1", "123456"), true);
  assert.equal(await consumeOtp(db, "u1", "123456"), false);
});

test("a code survives fewer than the cap of wrong guesses", async () => {
  const { db } = store();
  for (let i = 0; i < MAX_OTP_ATTEMPTS - 1; i++) assert.equal(await consumeOtp(db, "u1", "000000"), false);
  assert.equal(await consumeOtp(db, "u1", "123456"), true);
});

test("after the cap the right code is dead, and another user's guesses do not count", async () => {
  const { db, rows } = store();
  await consumeOtp(db, "u2", "000000");
  assert.equal(rows[0].failedAttempts, 0);
  for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) await consumeOtp(db, "u1", "000000");
  assert.equal(await consumeOtp(db, "u1", "123456"), false);
});

test("POST /auth/email-otp/verify enforces the cap for vendor users", async (t) => {
  const { db } = store();
  replace(t, "otpCode", db.otpCode);
  replace(t, "user", {
    findUnique: async () => ({ id: "u1", name: "V", isActive: true, vendorId: "vA", customerId: null, vendor: { status: "approved" }, role: { key: "erection_engineer" } }),
  });
  const { authRouter } = await import("../src/routes/auth");
  const call = await serveRouter(t, "/auth", authRouter);
  const verify = (code: string) => call("anon", "POST", "/auth/email-otp/verify", { email: "v@example.test", code });
  for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) assert.equal((await verify("000000")).status, 401);
  assert.equal((await verify("123456")).status, 401);
});

// The same cap guards the two customer doors (phone code and order-number code).
const customer = { id: "u1", name: "C", phone: "9000000001", isActive: true, customerId: "c1", vendorId: null, vendor: null, mustChangePassword: false, role: { key: "customer" } };
let doorOffset = 0;
const DOORS: [string, Record<string, unknown>][] = [
  ["/auth/otp/verify", { phone: "9000000001" }],
  ["/auth/customer/verify", { orderNumber: "TEST-1", phone: "9000000001" }],
];

for (const [path, body] of DOORS) {
  test(`POST ${path}: a right code works once; after the cap it is dead`, async (t) => {
    const before = process.env.PORTAL_ENABLED;
    delete process.env.PORTAL_ENABLED;
    t.after(() => { if (before !== undefined) process.env.PORTAL_ENABLED = before; });
    // The auth rate limiter (10 per 15 minutes) is shared by this file: step past its window between rounds.
    const realNow = Date.now.bind(Date);
    let skip = (doorOffset += 60 * 60_000);
    t.mock.method(Date, "now", () => realNow() + skip);
    const freshWindow = () => { skip += 16 * 60_000; };
    freshWindow();
    replace(t, "user", { findUnique: async () => customer, findUniqueOrThrow: async () => customer });
    replace(t, "order", { findUnique: async () => ({ orderNumber: "TEST-1", customer: { contacts: [customer] } }) });
    const { authRouter } = await import("../src/routes/auth");
    const call = await serveRouter(t, "/auth", authRouter);
    const verify = (code: string) => call("anon", "POST", path, { ...body, code });

    replace(t, "otpCode", store().db.otpCode);
    assert.equal((await verify("123456")).status, 200);
    assert.equal((await verify("123456")).status, 401, "single use");

    freshWindow();
    Object.defineProperty((await import("../src/lib/prisma")).prisma, "otpCode", { configurable: true, value: store().db.otpCode });
    for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) assert.equal((await verify("000000")).status, 401);
    assert.equal((await verify("123456")).status, 401);
  });
}
