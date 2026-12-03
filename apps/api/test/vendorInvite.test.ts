import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";
import { ALL_ACTORS, fakeUsers, replace, serveRouter } from "./_fakePrisma";
import { createVendorUsersRouter } from "../src/routes/vendorUsers";
import { authenticate } from "../src/middleware/auth";
import { fakeNormalise } from "./_fakeWaPhone";
import { renderEmail } from "../src/services/notifications/emailTemplates";

function world() {
  const users: any[] = [{ id: "uOld", email: "Old@Example.test", vendorId: "vA", name: "Old", isActive: true, passwordHash: "HASH", createdAt: new Date() }];
  const sent: any[] = [];
  const db = {
    vendor: {
      findUnique: async ({ where }: any) =>
        ({ vA: { id: "vA", name: "TEST Vendor Alpha", status: "approved" }, vP: { id: "vP", name: "Pending", status: "pending" } } as any)[where.id] ?? null,
    },
    user: {
      findMany: async ({ where }: any) => users.filter((u) => u.vendorId === where.vendorId),
      findFirst: async ({ where }: any) =>
        where.email
          ? users.find((u) => u.email.toLowerCase() === where.email.equals.toLowerCase()) ?? null
          : users.find((u) => u.id === where.id && u.vendorId === where.vendorId) ?? null,
      create: async ({ data }: any) => { const u = { id: "u" + (users.length + 1), createdAt: new Date(), ...data }; users.push(u); return u; },
    },
    role: { findUniqueOrThrow: async ({ where }: any) => ({ id: "role-" + where.key }) },
  };
  const router = createVendorUsersRouter({
    authenticate, db, portalUrl: () => "https://vendor.example.test",
    notify: async (args) => { sent.push(args); return [{ channel: "in_app", status: "sent" }, { channel: "email", status: "sent" }]; },
  });
  return { users, sent, router };
}

const BODY = { name: "TEST Vendor Alpha User", email: " New.User@Example.test " };

test("invite routes: only staff holding manage_vendors", async (t) => {
  fakeUsers(t);
  const w = world();
  const call = await serveRouter(t, "/vendors", w.router);
  for (const actor of [...ALL_ACTORS, "staffNoKeys", "internalEngineer"] as const) {
    const want = actor === "anon" ? 401 : actor === "staff" ? 200 : 403;
    assert.equal((await call(actor, "GET", "/vendors/vA/users")).status, want, actor);
    if (actor === "staff") continue;
    assert.equal((await call(actor, "POST", "/vendors/vA/users", BODY)).status, want, actor);
    assert.equal((await call(actor, "POST", "/vendors/vA/users/uOld/resend-invite")).status, want, actor);
  }
  assert.equal(w.users.length, 1);
  assert.equal(w.sent.length, 0);
});

test("invite creates a passwordless erection engineer for that vendor and e-mails the sign-in link", async (t) => {
  fakeUsers(t);
  const w = world();
  const call = await serveRouter(t, "/vendors", w.router);
  const r = await call("staff", "POST", "/vendors/vA/users", BODY);
  assert.equal(r.status, 201, r.text);
  const created = w.users[1];
  assert.equal(created.email, "new.user@example.test");
  assert.equal(created.roleId, "role-erection_engineer");
  assert.equal(created.vendorId, "vA");
  assert.equal(created.passwordHash, null);
  assert.equal(created.mustChangePassword, false);
  assert.equal(r.body.hasPassword, false);
  assert.equal(r.body.emailStatus, "sent");
  assert.deepEqual(w.sent[0], {
    recipientId: created.id,
    templateKey: "vendor_invite",
    data: { vendorName: "TEST Vendor Alpha", loginUrl: "https://vendor.example.test/login?email=new.user%40example.test" },
  });
  assert.equal((await call("staff", "POST", "/vendors/vA/users", BODY)).status, 409, "duplicate");
  assert.equal((await call("staff", "POST", "/vendors/vA/users", { name: "X", email: "old@example.test" })).status, 409, "case-insensitive duplicate");
  assert.equal((await call("staff", "POST", "/vendors/vP/users", { name: "X", email: "x@example.test" })).status, 409, "not approved");
  assert.equal((await call("staff", "POST", "/vendors/nope/users", { name: "X", email: "x@example.test" })).status, 404);
});

test("member list never carries password hashes; resend is limited to this vendor's users", async (t) => {
  fakeUsers(t);
  const w = world();
  const call = await serveRouter(t, "/vendors", w.router);
  const list = await call("staff", "GET", "/vendors/vA/users");
  assert.ok(!list.text.includes("HASH"));
  assert.equal(list.body[0].hasPassword, true);
  assert.equal((await call("staff", "POST", "/vendors/vA/users/uOld/resend-invite")).status, 200);
  assert.equal((await call("staff", "POST", "/vendors/vA/users/other/resend-invite")).status, 404);
});

test("the router leaves other /vendors paths alone (public registration still reaches its handler)", async (t) => {
  const w = world();
  const app = express();
  app.use(express.json());
  app.use("/vendors", w.router);
  app.post("/vendors/register", (_req, res) => void res.json({ reached: true }));
  const server = app.listen(0);
  t.after(() => server.close());
  const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/vendors/register`, { method: "POST" });
  assert.deepEqual(await r.json(), { reached: true });
});

test("an invited (passwordless) user gets a plain 401 from the password door", async (t) => {
  replace(t, "user", { findUnique: async () => ({ id: "u2", passwordHash: null, isActive: true, role: { key: "erection_engineer" }, vendor: { status: "approved" } }) });
  t.mock.method(bcrypt, "compare", async () => { throw new Error("must not compare against a null hash"); });
  const { authRouter } = await import("../src/routes/auth");
  const call = await serveRouter(t, "/auth", authRouter);
  const r = await call("anon", "POST", "/auth/login", { email: "new.user@example.test", password: "whatever-123" });
  assert.equal(r.status, 401);
});

test("the invite e-mail escapes the vendor name", () => {
  const mail = renderEmail("vendor_invite", { vendorName: "<b>x</b>", loginUrl: "https://vendor.example.test/login" });
  assert.ok(!mail.html.includes("<b>x</b>"));
  assert.match(mail.text, /vendor\.example\.test\/login/);
});

// ---- mobile number for WhatsApp sign-in ----
function phoneWorld() {
  const users: any[] = [
    { id: "uA", email: "a@example.test", vendorId: "vA", name: "A", isActive: true, phone: null, createdAt: new Date(), roleKey: "erection_engineer" },
    { id: "uStaff", email: "s@example.test", vendorId: null, name: "S", isActive: true, phone: "0000000002", createdAt: new Date(), roleKey: "management" },
  ];
  const clash = { value: false };
  const p2002 = () => Object.assign(new Error("unique"), { code: "P2002", meta: { target: ["phone"] } });
  const db = {
    vendor: { findUnique: async () => ({ id: "vA", name: "TEST Vendor Alpha", status: "approved" }) },
    role: { findUniqueOrThrow: async () => ({ id: "role-eng" }) },
    user: {
      findMany: async ({ where }: any) => (where.phone ? users.filter((u) => u.phone !== null) : users.filter((u) => u.vendorId === where.vendorId)),
      findFirst: async ({ where }: any) => (where.email ? null : users.find((u) => u.id === where.id && u.vendorId === where.vendorId && u.roleKey === where.role.key) ?? null),
      create: async ({ data }: any) => { if (clash.value) throw p2002(); const u = { id: "u" + users.length, createdAt: new Date(), ...data }; users.push(u); return u; },
      update: async ({ where, data }: any) => { if (clash.value) throw p2002(); return Object.assign(users.find((u) => u.id === where.id), data); },
    },
  };
  const router = createVendorUsersRouter({ authenticate, db, normalise: fakeNormalise, portalUrl: () => "https://vendor.example.test", notify: async () => [] });
  return { users, clash, router };
}

test("staff set, change and clear a vendor user's mobile; stored normalised, duplicates refused, never logged", async (t) => {
  fakeUsers(t);
  const logs: string[] = [];
  for (const k of ["log", "error", "warn", "info"] as const) t.mock.method(console, k, (...a: unknown[]) => void logs.push(a.map(String).join(" ")));
  const w = phoneWorld();
  const call = await serveRouter(t, "/vendors", w.router);
  const set = (phone: unknown, user = "uA", vendor = "vA") => call("staff", "PUT", `/vendors/${vendor}/users/${user}/phone`, { phone });

  const ok = await set("+91 00000-00001");
  assert.equal(ok.status, 200, ok.text);
  assert.equal(w.users[0].phone, "+910000000001");
  assert.equal(ok.body.phone, "+910000000001");
  assert.equal((await set("0000000001")).status, 200, "its own number again");
  assert.equal((await set("12345")).status, 400);
  assert.equal((await set("0000000002")).status, 409, "same number in another format on another login");
  assert.equal((await set("+910000000003", "uStaff")).status, 404, "not this vendor's user");
  assert.equal((await set("+910000000003", "uA", "vB")).status, 404);
  w.clash.value = true;
  assert.equal((await set("+910000000003")).status, 409, "unique constraint");
  w.clash.value = false;
  assert.equal((await set(null)).status, 200);
  assert.equal(w.users[0].phone, null);
  assert.deepEqual(logs, []);
});

test("invite takes an optional mobile, validated the same way", async (t) => {
  fakeUsers(t);
  const w = phoneWorld();
  const call = await serveRouter(t, "/vendors", w.router);
  const invite = (email: string, phone?: string) => call("staff", "POST", "/vendors/vA/users", { name: "N", email, phone });
  assert.equal((await invite("n1@example.test", "12345")).status, 400);
  assert.equal((await invite("n1@example.test", "+910000000002")).status, 409);
  const ok = await invite("n1@example.test", "0000000004");
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.phone, "+910000000004");
  const none = await invite("n2@example.test", "");
  assert.equal(none.status, 201);
  assert.equal(none.body.phone, null);
  w.clash.value = true;
  assert.equal((await invite("n3@example.test", "0000000005")).status, 409);
});

test("mobile route: only staff holding manage_vendors", async (t) => {
  fakeUsers(t);
  const w = phoneWorld();
  const call = await serveRouter(t, "/vendors", w.router);
  for (const actor of [...ALL_ACTORS, "staffNoKeys", "internalEngineer"] as const) {
    if (actor === "staff") continue;
    assert.equal((await call(actor, "PUT", "/vendors/vA/users/uA/phone", { phone: "0000000001" })).status, actor === "anon" ? 401 : 403, actor);
  }
  assert.equal(w.users[0].phone, null);
});
