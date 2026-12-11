import "./_testEnv";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DB, installFakePrisma, mkCustomer, mkLocation, mkUser, resetDb } from "./_portalFake";
import { PORTAL_HEADERS, createPortalAuth } from "../src/services/portalAuth";
import { sha256Hex, signBridgeRequest } from "../src/services/whatsappBridgeAuth";
import { findForbiddenKeys } from "../src/lib/portalProjection";
import { rawParser } from "../src/routes/portal/common";
import { createTeamRouter } from "../src/routes/portal/team";

const SECRET = "portal-secret-0123456789";
let server: Server, server2: Server; let base = "";
const alerts: Array<{ what: string; details: string[] }> = [];
const listen = (app: express.Express) => new Promise<Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const urlOf = (s: Server) => "http://127.0.0.1:" + (s.address() as AddressInfo).port;

before(async () => {
  process.env.PORTAL_ENABLED = "true"; process.env.PORTAL_BRIDGE_KEYS = "p1:" + SECRET;
  installFakePrisma(); seed();
  const { portalRouter } = await import("../src/routes/portal/index");
  const app = express(); app.use("/portal", portalRouter);
  server = await listen(app); base = urlOf(server);
  // second app: the team router with a spy alert (one that throws, to prove a mail failure never fails the request)
  const app2 = express(); app2.use("/portal", rawParser, createPortalAuth());
  app2.use("/portal/team", createTeamRouter(async (_r, u) => { alerts.push({ what: u.what, details: u.details }); throw new Error("mail down"); }));
  server2 = await listen(app2);
});
after(() => { server.close(); server2.close(); });

function seed() {
  resetDb();
  DB.roles.push({ id: "r_cust", key: "customer" });
  mkCustomer("C1", "Deccan"); mkCustomer("C2", "Other Co");
  mkLocation("L_blr", "C1", "Bangalore"); mkLocation("L_mng", "C1", "Mangalore"); mkLocation("L_old", "C1", "Mysore", false); mkLocation("L_x", "C2", "Pune");
  mkUser("uAdmin", "C1", null, { phone: "+919876500001", email: "ferosem+prime@gmail.com" }); mkUser("uLegacy", "C1", null);
  mkUser("uBlr", "C1", "L_blr", { phone: "+919876500002" }); mkUser("uMng", "C1", "L_mng"); mkUser("uOld", "C1", "L_old");
  mkUser("uOther", "C2", null); mkUser("uPune", "C2", "L_x");
  mkUser("uStaff", null, null, { role: { key: "management" }, email: "Staff@Example.test" }); mkUser("uOff", "C1", null, { isActive: false });
}
function call(uid: string, method: string, path: string, body?: unknown, b = base) {
  const pathQuery = path + (path.includes("?") ? "&" : "?") + "uid=" + uid;
  const payload = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000)); const nonce = crypto.randomBytes(16).toString("hex");
  return fetch(b + "/portal" + pathQuery, { method, body: method === "GET" ? undefined : payload, headers: { [PORTAL_HEADERS.keyId]: "p1", [PORTAL_HEADERS.timestamp]: ts, [PORTAL_HEADERS.nonce]: nonce, [PORTAL_HEADERS.signature]: signBridgeRequest(SECRET, method, "/portal" + pathQuery, ts, nonce, sha256Hex(payload)), "content-type": "application/json" } });
}
const send = async (uid: string, method: string, path: string, body?: unknown) => { const r = await call(uid, method, path, body); return { status: r.status, body: await r.json().catch(() => null) as any }; };
const mine = (id: string) => DB.users.find((u) => u.id === id)!;
const primes = () => DB.users.filter((u) => u.customerId && u.customerLocationId == null).map((u) => u.id).sort();
const snap = () => JSON.stringify(DB.users.map((u) => ({ ...u })));
const NEW = { name: "Sub One", email: "ferosem+sub1@gmail.com", phone: "98765 00099", locationId: "L_blr" };

test("prime lists only its own customer's team; main contacts are flagged read-only", async () => {
  const r = await send("uAdmin", "GET", "/team");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.members.map((m: any) => m.id).sort(), ["uAdmin", "uBlr", "uLegacy", "uMng", "uOff", "uOld"]);
  const byId = Object.fromEntries(r.body.members.map((m: any) => [m.id, m]));
  assert.ok(byId.uAdmin.main && byId.uAdmin.you && byId.uLegacy.main && !byId.uBlr.main && !byId.uBlr.you);
  assert.equal(byId.uBlr.location.name, "Bangalore");
  assert.deepEqual(r.body.locations.map((l: any) => l.id).sort(), ["L_blr", "L_mng"]); // active only
  assert.deepEqual(findForbiddenKeys(r.body), []);
  assert.equal(JSON.stringify(r.body).includes("createdBy"), false);
});

test("prime adds a subordinate: customer role, own customer, chosen location, createdById stored but never returned", async () => {
  const r = await send("uAdmin", "POST", "/team", NEW);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = DB.users.find((u) => u.email === "ferosem+sub1@gmail.com")!;
  assert.equal(row.role.key, "customer"); assert.equal(row.customerId, "C1"); assert.equal(row.customerLocationId, "L_blr");
  assert.equal(row.createdById, "uAdmin"); assert.equal(row.phone, "+919876500099"); assert.equal(row.isActive, true); assert.equal(row.mustChangePassword, false);
  assert.deepEqual(findForbiddenKeys(r.body), []); assert.equal(JSON.stringify(r.body).includes("createdBy"), false);
  assert.equal(r.body.member.main, false);
  const me = await send(row.id, "GET", "/me"); assert.equal(me.status, 200); assert.equal(me.body.isAdmin, false); assert.equal(me.body.canManageTeam, false);
  assert.equal((await send(row.id, "GET", "/team")).status, 403);
  assert.equal((await send("uAdmin", "GET", "/me")).body.canManageTeam, true);
});

test("only a main contact may use the team routes; inactive, staff and unknown users never reach them", async () => {
  for (const [m, p, b] of [["GET", "/team"], ["POST", "/team", NEW], ["PATCH", "/team/uMng", { name: "x" }], ["POST", "/team/uMng/deactivate"], ["POST", "/team/uMng/reactivate"]] as const)
    assert.equal((await send("uBlr", m, p, b)).status, 403, "location user " + m + p);
  for (const u of ["uOff", "uStaff", "ghost", "uOld"]) assert.equal((await send(u, "GET", "/team")).status, 403, u);
  const before = snap();
  const sub = await send("uAdmin", "POST", "/team/uMng/deactivate"); assert.equal(sub.status, 200);
  assert.equal((await send("uMng", "GET", "/me")).status, 403); // deactivated member is locked out
  assert.equal((await send("uMng", "GET", "/team")).status, 403);
  await send("uAdmin", "POST", "/team/uMng/reactivate"); assert.equal(mine("uMng").isActive, true);
  void before;
});

test("a forged / unsigned request is 401", async () => {
  const r = await fetch(base + "/portal/team?uid=uAdmin", { headers: { [PORTAL_HEADERS.keyId]: "p1", [PORTAL_HEADERS.timestamp]: String(Math.floor(Date.now() / 1000)), [PORTAL_HEADERS.nonce]: "a".repeat(32), [PORTAL_HEADERS.signature]: "b".repeat(64) } });
  assert.equal(r.status, 401);
});

test("promotion attempts: no null-location user is created or changed, whatever the body says", async () => {
  const p0 = primes(), s0 = snap();
  const base1 = { name: "Evil", email: "ferosem+evil@gmail.com", locationId: "L_blr" };
  for (const loc of [null, "", undefined]) assert.equal((await send("uAdmin", "POST", "/team", { ...base1, locationId: loc })).status, 400, String(loc));
  for (const extra of [{ customerLocationId: null }, { isAdmin: true }, { roleKey: "management" }, { roleId: "r_x" }, { customerId: "C2" }, { vendorId: "v1" }, { isActive: false }, { password: "x" }, { createdById: "uStaff" }, { title: "boss" }])
    assert.equal((await send("uAdmin", "POST", "/team", { ...base1, ...extra })).status, 400, JSON.stringify(extra));
  assert.equal((await call("uAdmin", "POST", "/team", '{"name":"Evil","email":"ferosem+evil@gmail.com","locationId":"L_blr","__proto__":{"customerLocationId":null}}')).status, 400);
  assert.equal(s0, snap()); // nothing was created
  for (const body of [{ locationId: null }, { locationId: "" }, { customerLocationId: null }, { customerLocationId: "L_mng" }, { roleId: "r_x" }, {}, { isActive: false }])
    assert.equal((await send("uAdmin", "PATCH", "/team/uBlr", body)).status, 400, JSON.stringify(body));
  assert.equal((await send("uAdmin", "PATCH", "/team/uLegacy", { name: "Hacked" })).status, 404); // another main contact
  assert.equal((await send("uAdmin", "PATCH", "/team/uAdmin", { name: "Me" })).status, 404); // self
  assert.equal((await send("uAdmin", "POST", "/team/uLegacy/deactivate")).status, 404);
  assert.equal((await send("uAdmin", "POST", "/team/uAdmin/deactivate")).status, 404);
  assert.equal(s0, snap()); assert.deepEqual(primes(), p0);
});

test("cross-tenant and wrong-kind targets are 404 and untouched; foreign or deactivated locations are 400", async () => {
  const s0 = snap();
  for (const id of ["uOther", "uPune", "uStaff", "ghost"]) for (const [m, p, b] of [["PATCH", "/team/" + id, { name: "x" }], ["POST", "/team/" + id + "/deactivate"], ["POST", "/team/" + id + "/reactivate"]] as const)
    assert.equal((await send("uAdmin", m, p, b)).status, 404, id + p);
  assert.equal(s0, snap());
  for (const loc of ["L_x", "L_old", "nope"]) {
    assert.equal((await send("uAdmin", "POST", "/team", { ...NEW, email: "ferosem+loc@gmail.com", phone: undefined, locationId: loc })).status, 400, loc);
    assert.equal((await send("uAdmin", "PATCH", "/team/uBlr", { locationId: loc })).status, 400, loc);
  }
  assert.equal(mine("uBlr").customerLocationId, "L_blr");
  assert.equal((await send("uAdmin", "POST", "/team/uOld/reactivate")).status, 409); // its location is deactivated
  // other customer's prime cannot touch C1 people
  assert.equal((await send("uOther", "PATCH", "/team/uBlr", { name: "x" })).status, 404);
});

test("duplicate e-mail (any case, any user kind) and mobile (last 10 digits) are 409; bad values 400; mobile-only create 400", async () => {
  const mk = (o: object) => ({ ...NEW, email: "ferosem+dup@gmail.com", phone: undefined, ...o });
  assert.equal((await send("uAdmin", "POST", "/team", mk({ email: "UBLR@example.test" }))).status, 409);
  assert.equal((await send("uAdmin", "POST", "/team", mk({ email: "staff@example.test" }))).status, 409);
  assert.equal((await send("uAdmin", "POST", "/team", mk({ phone: "09876500001" }))).status, 409); // uAdmin stored +91...
  assert.equal((await send("uAdmin", "POST", "/team", mk({ phone: "+91 98765 00002" }))).status, 409);
  assert.equal((await send("uAdmin", "POST", "/team", mk({ phone: "12345" }))).status, 400);
  assert.equal((await send("uAdmin", "POST", "/team", mk({ email: "not-an-email" }))).status, 400);
  assert.equal((await send("uAdmin", "POST", "/team", { name: "No Mail", phone: "9876500055", locationId: "L_blr" })).status, 400);
  assert.equal((await send("uAdmin", "PATCH", "/team/uMng", { email: "FEROSEM+PRIME@gmail.com" })).status, 409);
  assert.equal((await send("uAdmin", "PATCH", "/team/uMng", { phone: "9876500001" })).status, 409);
  assert.equal((await send("uAdmin", "PATCH", "/team/uMng", { phone: "9876500002" })).status, 409);
  assert.equal((await send("uAdmin", "PATCH", "/team/uBlr", { phone: "9876500002" })).status, 200); // own number is not a clash
});

test("edit: rename, move to another active location, clear mobile; response is whitelisted", async () => {
  const r = await send("uAdmin", "PATCH", "/team/uBlr", { name: "  Renamed  ", locationId: "L_mng", phone: "", email: "FEROSEM+Ren@gmail.com" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(mine("uBlr").name, "Renamed"); assert.equal(mine("uBlr").customerLocationId, "L_mng"); assert.equal(mine("uBlr").phone, null); assert.equal(mine("uBlr").email, "ferosem+ren@gmail.com");
  assert.deepEqual(Object.keys(r.body.member).sort(), ["active", "email", "id", "location", "main", "name", "phone", "you"]);
  assert.equal(r.body.member.location.name, "Mangalore");
});

test("unknown fields and malformed JSON are 400", async () => {
  assert.equal((await send("uAdmin", "PATCH", "/team/uMng", { name: "x", extra: 1 })).status, 400);
  assert.equal((await send("uAdmin", "POST", "/team/uMng/deactivate", { isActive: true })).status, 400);
  assert.equal((await call("uAdmin", "POST", "/team", "{nope")).status, 400);
});

test("a unique-constraint race (P2002) on create is 409, not 500", async () => {
  const orig = (await import("../src/lib/prisma")).prisma as any;
  const real = orig.user.create;
  orig.user.create = async () => { throw Object.assign(new Error("Unique"), { code: "P2002" }); };
  try { assert.equal((await send("uAdmin", "POST", "/team", { ...NEW, email: "ferosem+race@gmail.com", phone: undefined })).status, 409); }
  finally { orig.user.create = real; }
});

test("staff are alerted after every write, and a mail failure never fails the request", async () => {
  alerts.length = 0; base = urlOf(server2);
  try {
    const c = await call("uAdmin", "POST", "/team", { name: "Alert", email: "ferosem+alert@gmail.com", locationId: "L_mng" }, base);
    assert.equal(c.status, 201);
    const id = (await c.json() as any).member.id;
    assert.equal((await call("uAdmin", "PATCH", "/team/" + id, { name: "Alert2" }, base)).status, 200);
    assert.equal((await call("uAdmin", "POST", "/team/" + id + "/deactivate", undefined, base)).status, 200);
    assert.equal((await call("uAdmin", "POST", "/team/" + id + "/reactivate", undefined, base)).status, 200);
  } finally { base = urlOf(server); }
  assert.deepEqual(alerts.map((a) => a.what), ["Portal user added", "Portal user changed", "Portal user deactivated", "Portal user reactivated"]);
  assert.ok(alerts.every((a) => !a.details.join(" ").match(/\+91|98765/))); // never the mobile number
});

test("a unique-constraint race (P2002) on PATCH is 409; a member of a deactivated location cannot be edited or moved out", async () => {
  const orig = (await import("../src/lib/prisma")).prisma as any;
  const real = orig.user.updateMany;
  orig.user.updateMany = async () => { throw Object.assign(new Error("Unique"), { code: "P2002" }); };
  try { assert.equal((await send("uAdmin", "PATCH", "/team/uMng", { name: "Race" })).status, 409); }
  finally { orig.user.updateMany = real; }
  const s0 = snap();
  assert.equal((await send("uAdmin", "PATCH", "/team/uOld", { locationId: "L_blr" })).status, 409);
  assert.equal(s0, snap());
});

test("team cap: a full customer cannot add more", async () => {
  const have = DB.users.filter((u) => u.customerId === "C1" && u.role.key === "customer").length;
  for (let i = have; i < 100; i++) mkUser("fill" + i, "C1", "L_blr", { email: "fill" + i + "@example.test" });
  assert.equal((await send("uAdmin", "POST", "/team", { name: "Over", email: "ferosem+over@gmail.com", locationId: "L_blr" })).status, 409);
});
