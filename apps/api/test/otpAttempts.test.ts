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
