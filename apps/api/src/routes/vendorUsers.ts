/**
 * Staff invite vendor users (plan section 3): a login for vendor.zanf.org with no password - they sign in with
 * the e-mailed code. Dependency-injected router mounted at /vendors BEFORE vendorsRouter; auth is per route so
 * the public POST /vendors/register is never touched.
 */
import { Router, type RequestHandler, type Response } from "express";
import { createVendorUserSchema, PERMISSION_KEY, ROLE_KEY, VENDOR_STATUS, vendorUserPhoneSchema } from "@recd/shared";
import { requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";
import { asString } from "../lib/params";
import { normalisePhone } from "../services/portalDomain";
import type { NormalisePhone } from "../services/vendorWaPolicy";

const BAD_PHONE = "Enter a valid 10-digit mobile number";
const PHONE_TAKEN = "That mobile number is already on another login";
const isPhoneClash = (err: unknown) => {
  const e = err as { code?: string; meta?: { target?: unknown } } | null;
  return e?.code === "P2002" && String(e.meta?.target ?? "").includes("phone");
};

export interface VendorUsersDeps {
  authenticate: RequestHandler;
  db: any;
  /** The notification service's send(); best effort. Resolves the NotificationLog rows. */
  notify: (args: { recipientId: string; templateKey: string; data: Record<string, unknown> }) => Promise<{ channel: string; status: string }[]>;
  portalUrl: () => string;
  /** Injected by tests; defaults to the portal's Indian-mobile rule. */
  normalise?: NormalisePhone;
}

/** Never the password hash: only whether one exists. */
function memberView(u: any) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone ?? null, title: u.title, isActive: u.isActive, hasPassword: !!u.passwordHash, createdAt: u.createdAt };
}

export function createVendorUsersRouter(deps: VendorUsersDeps): Router {
  const router = Router();
  const staffOnly = [deps.authenticate, requirePermission(PERMISSION_KEY.MANAGE_VENDORS), denyExternalAccounts];

  async function invite(vendor: { name: string }, user: { id: string; email: string }): Promise<string> {
    const loginUrl = `${deps.portalUrl()}/login?email=${encodeURIComponent(user.email)}`;
    try {
      const rows = await deps.notify({ recipientId: user.id, templateKey: "vendor_invite", data: { vendorName: vendor.name, loginUrl } });
      return rows.find((r) => r.channel === "email")?.status ?? "not_sent";
    } catch (err) {
      console.error("Vendor invite notification failed", err);
      return "failed";
    }
  }

  async function approvedVendor(id: string, res: Response) {
    const vendor = await deps.db.vendor.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
    if (!vendor) { res.status(404).json({ error: "Vendor not found" }); return null; }
    if (vendor.status !== VENDOR_STATUS.APPROVED) { res.status(409).json({ error: "Approve the vendor before inviting its users" }); return null; }
    return vendor;
  }

  const normalise = deps.normalise ?? normalisePhone;

  /** Stored numbers are free text (the Users page saves them as typed), so compare them normalised. Never logged. */
  async function phoneTaken(phoneE164: string, exceptUserId?: string): Promise<boolean> {
    const rows = await deps.db.user.findMany({ where: { phone: { not: null } }, select: { id: true, phone: true } });
    return rows.some((u: any) => u.id !== exceptUserId && normalise(u.phone ?? "") === phoneE164);
  }

  router.get("/:id/users", ...staffOnly, async (req: AuthenticatedRequest, res) => {
    const vendorId = asString(req.params.id);
    if (!(await deps.db.vendor.findUnique({ where: { id: vendorId }, select: { id: true } }))) return void res.status(404).json({ error: "Vendor not found" });
    const users = await deps.db.user.findMany({ where: { vendorId }, orderBy: { createdAt: "asc" } });
    res.json(users.map(memberView));
  });

  router.post("/:id/users", ...staffOnly, async (req: AuthenticatedRequest, res) => {
    const parsed = createVendorUserSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const vendor = await approvedVendor(asString(req.params.id), res);
    if (!vendor) return;
    // Existing accounts may be stored in mixed case; the sign-in code door matches the lower-cased address.
    const taken = await deps.db.user.findFirst({ where: { email: { equals: parsed.data.email, mode: "insensitive" } }, select: { id: true } });
    if (taken) return void res.status(409).json({ error: "A user with that e-mail already exists" });

    let phone: string | null = null;
    if (parsed.data.phone) {
      phone = normalise(parsed.data.phone);
      if (!phone) return void res.status(400).json({ error: BAD_PHONE });
      if (await phoneTaken(phone)) return void res.status(409).json({ error: PHONE_TAKEN });
    }

    const role = await deps.db.role.findUniqueOrThrow({ where: { key: ROLE_KEY.ERECTION_ENGINEER } });
    let user: any;
    try {
      user = await deps.db.user.create({
        data: {
          ...(phone ? { phone } : {}),
          name: parsed.data.name,
          email: parsed.data.email,
          title: parsed.data.title ?? null,
          roleId: role.id,
          vendorId: vendor.id,
          passwordHash: null,
          mustChangePassword: false,
          isActive: true,
          createdById: req.auth!.userId,
        },
      });
    } catch (err) {
      if (isPhoneClash(err)) return void res.status(409).json({ error: PHONE_TAKEN });
      throw err;
    }
    const emailStatus = await invite(vendor, user);
    res.status(201).json({ ...memberView(user), emailStatus });
  });

  /** Set or clear a vendor user's mobile (used for WhatsApp sign-in codes). */
  router.put("/:id/users/:userId/phone", ...staffOnly, async (req: AuthenticatedRequest, res) => {
    const parsed = vendorUserPhoneSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: BAD_PHONE });
    const user = await deps.db.user.findFirst({
      where: { id: asString(req.params.userId), vendorId: asString(req.params.id), role: { key: ROLE_KEY.ERECTION_ENGINEER } },
    });
    if (!user) return void res.status(404).json({ error: "User not found for this vendor" });
    let phone: string | null = null;
    if (parsed.data.phone) {
      phone = normalise(parsed.data.phone);
      if (!phone) return void res.status(400).json({ error: BAD_PHONE });
      if (await phoneTaken(phone, user.id)) return void res.status(409).json({ error: PHONE_TAKEN });
    }
    try {
      res.json(memberView(await deps.db.user.update({ where: { id: user.id }, data: { phone } })));
    } catch (err) {
      if (isPhoneClash(err)) return void res.status(409).json({ error: PHONE_TAKEN });
      throw err;
    }
  });

  router.post("/:id/users/:userId/resend-invite", ...staffOnly, async (req: AuthenticatedRequest, res) => {
    const vendor = await approvedVendor(asString(req.params.id), res);
    if (!vendor) return;
    const user = await deps.db.user.findFirst({ where: { id: asString(req.params.userId), vendorId: vendor.id } });
    if (!user?.email) return void res.status(404).json({ error: "User not found for this vendor" });
    if (!user.isActive) return void res.status(409).json({ error: "This user is deactivated. Activate the account first." });
    res.json({ emailStatus: await invite(vendor, user) });
  });

  return router;
}
