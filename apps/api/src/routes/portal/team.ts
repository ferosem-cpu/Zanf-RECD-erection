/** /portal/team: the company's main contact (customerLocationId = null) manages its own location users.
 *  Hard rules, all enforced here and never in the UI: customerId always comes from the signed-in identity; the location is always a
 *  non-null ACTIVE location of that customer; targets must be non-main customer users of the same customer; unknown keys are 400. */
import { Router, type Request, type RequestHandler } from "express";
import { ROLE_KEY } from "@recd/shared";
import { h, ok, jsonBody, portalPrisma as prisma, param } from "./common";
import { MAX_TEAM_USERS, cleanEmail, cleanPhone, createMemberSchema, emailTaken, emptyBodySchema, isUniqueRace, memberView, patchMemberSchema, phoneTaken } from "../../services/portalTeam";
import type { CustomerUpdate } from "../../services/portalMail";
import type { z } from "zod";

export type AlertFn = (req: Request, u: Omit<CustomerUpdate, "customer" | "location" | "by">) => Promise<void>;

const select = { id: true, name: true, email: true, phone: true, isActive: true, customerLocationId: true, customerLocation: { select: { id: true, name: true, active: true } } } as const;
const requirePrime: RequestHandler = (req, res, next) => {
  if (req.portal!.customerLocationId !== null) return void res.status(403).json({ error: "Only your company's main contact can manage the team" });
  next();
};
const bad = (res: import("express").Response, e: z.ZodError) => res.status(400).json({ error: e.issues[0]?.message ?? "Invalid request", fields: e.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
const notFound = (res: import("express").Response) => res.status(404).json({ error: "Not found" });
const emailInUse = (res: import("express").Response) => res.status(409).json({ error: "This e-mail is already in use" });
const phoneInUse = (res: import("express").Response) => res.status(409).json({ error: "This mobile number is already in use" });

export function createTeamRouter(rawAlert: AlertFn): Router {
  /** A staff-mail failure must never fail (or undo the report of) a write that already committed. */
  const alert: AlertFn = async (req, u) => { try { await rawAlert(req, u); } catch { /* best effort */ } };
  const r = Router();
  r.use(requirePrime);

  const ownActiveLocation = (customerId: string, id: string) => prisma.customerLocation.findFirst({ where: { id, customerId, active: true }, select: { id: true, name: true } });
  /** Non-main customer user of the caller's own customer, never the caller. */
  const target = (req: Request) => prisma.user.findFirst({
    where: { id: param(req.params.id), customerId: req.portal!.customerId, role: { key: ROLE_KEY.CUSTOMER }, customerLocationId: { not: null } }, select,
  }).then((u) => (u && u.id !== req.portal!.userId ? u : null));
  const reread = async (req: Request, id: string) => {
    const u = await prisma.user.findFirst({ where: { id, customerId: req.portal!.customerId }, select });
    return u ? memberView(u, req.portal!.userId) : null;
  };
  const details = (m: { name: string; email: string | null; location: { name: string } | null } | null) => (m ? [m.name, m.email ?? "", "Location: " + (m.location?.name ?? "-")] : []);

  r.get("/", h(async (req, res) => {
    const customerId = req.portal!.customerId;
    const [users, locs] = await Promise.all([
      prisma.user.findMany({ where: { customerId, role: { key: ROLE_KEY.CUSTOMER } }, select }),
      prisma.customerLocation.findMany({ where: { customerId, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
    const members = users.map((u) => memberView(u, req.portal!.userId)).sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name));
    ok(res, { members, locations: locs });
  }));

  r.post("/", h(async (req, res) => {
    const p = createMemberSchema.safeParse(jsonBody(req));
    if (!p.success) return void bad(res, p.error);
    const customerId = req.portal!.customerId;
    const loc = await ownActiveLocation(customerId, p.data.locationId);
    if (!loc) return void res.status(400).json({ error: "Choose one of your active locations" });
    if ((await prisma.user.count({ where: { customerId, role: { key: ROLE_KEY.CUSTOMER } } })) >= MAX_TEAM_USERS) return void res.status(409).json({ error: "Your team is full. Please contact Zan-F." });
    const email = cleanEmail(p.data.email), phone = cleanPhone(p.data.phone);
    if (await emailTaken(prisma, email)) return void emailInUse(res);
    if (phone && (await phoneTaken(prisma, phone))) return void phoneInUse(res);
    const role = await prisma.role.findUniqueOrThrow({ where: { key: ROLE_KEY.CUSTOMER } });
    let created;
    try {
      created = await prisma.user.create({
        data: { name: p.data.name, email, phone, roleId: role.id, customerId, customerLocationId: loc.id, isActive: true, mustChangePassword: false, createdById: req.portal!.userId },
        select,
      });
    } catch (e) {
      if (isUniqueRace(e)) return void res.status(409).json({ error: "This e-mail or mobile number is already in use" });
      throw e;
    }
    const view = memberView(created, req.portal!.userId);
    await alert(req, { what: "Portal user added", details: details(view), adminPath: "/customers/" + customerId });
    ok(res, { member: view }, 201);
  }));

  r.patch("/:id", h(async (req, res) => {
    const p = patchMemberSchema.safeParse(jsonBody(req));
    if (!p.success) return void bad(res, p.error);
    const t = await target(req);
    if (!t) return void notFound(res);
    if (!t.customerLocation?.active) return void res.status(409).json({ error: "Ask Zan-F to reactivate " + (t.customerLocation?.name ?? "this location") + " first." }); // staff locked this person out by deactivating the location
    const customerId = req.portal!.customerId;
    const data: { name?: string; email?: string; phone?: string | null; customerLocationId?: string } = {};
    if (p.data.name !== undefined) data.name = p.data.name;
    if (p.data.locationId !== undefined) {
      const loc = await ownActiveLocation(customerId, p.data.locationId);
      if (!loc) return void res.status(400).json({ error: "Choose one of your active locations" });
      data.customerLocationId = loc.id;
    }
    if (p.data.email !== undefined) {
      const email = cleanEmail(p.data.email);
      if (await emailTaken(prisma, email, t.id)) return void emailInUse(res);
      data.email = email;
    }
    if (p.data.phone !== undefined) {
      const phone = cleanPhone(p.data.phone);
      if (phone && (await phoneTaken(prisma, phone, t.id))) return void phoneInUse(res);
      data.phone = phone;
    }
    try {
      const w = await prisma.user.updateMany({ where: { id: t.id, customerId, role: { key: ROLE_KEY.CUSTOMER }, customerLocationId: { not: null } }, data });
      if (w.count !== 1) return void notFound(res);
    } catch (e) {
      if (isUniqueRace(e)) return void res.status(409).json({ error: "This e-mail or mobile number is already in use" });
      throw e;
    }
    const view = await reread(req, t.id);
    if (!view) return void notFound(res);
    await alert(req, { what: "Portal user changed", details: details(view), adminPath: "/customers/" + customerId });
    ok(res, { member: view });
  }));

  const toggle = (active: boolean) => h(async (req, res) => {
    const p = emptyBodySchema.safeParse(jsonBody(req));
    if (!p.success) return void bad(res, p.error);
    const t = await target(req);
    if (!t) return void notFound(res);
    if (active && !t.customerLocation?.active) return void res.status(409).json({ error: "Ask Zan-F to reactivate " + (t.customerLocation?.name ?? "this location") + " first." });
    const customerId = req.portal!.customerId;
    const w = await prisma.user.updateMany({ where: { id: t.id, customerId, role: { key: ROLE_KEY.CUSTOMER }, customerLocationId: { not: null } }, data: { isActive: active } });
    if (w.count !== 1) return void notFound(res);
    const view = await reread(req, t.id);
    if (!view) return void notFound(res);
    await alert(req, { what: active ? "Portal user reactivated" : "Portal user deactivated", details: details(view), adminPath: "/customers/" + customerId });
    ok(res, { member: view });
  });
  r.post("/:id/deactivate", toggle(false));
  r.post("/:id/reactivate", toggle(true));
  return r;
}
