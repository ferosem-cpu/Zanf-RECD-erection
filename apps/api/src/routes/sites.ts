import { Router } from "express";
import { closeSiteIfPaidSafe } from "../services/paidSiteClose";
import { z } from "zod";
import { getFile } from "../lib/portalStorage";
import {
  createStageEventSchema,
  confirmExhaustHookupSchema,
  uploadSitePhotoSchema,
  assignSiteVendorSchema,
  updateSiteLocationSchema,
  updateSiteDetailsSchema,
  createSiteContactSchema,
  updateSiteContactSchema,
  setSiteDocumentRequirementsSchema,
  upsertRecdDeliverySchema,
  cloneOrderForSiteSchema,
  PERMISSION_KEY,
  PENDING_ACTION_CATEGORY,
  VENDOR_STATUS,
  STAGE_KEY,
} from "@recd/shared";
import { prisma } from "../lib/prisma";
import { vendorSiteView, VENDOR_HIDDEN_ATTACHMENT_KINDS } from "../lib/externalViews";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";
import { findSiteForStageEvent, notifyStageEvent } from "../services/stageEvents";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { send as sendNotification } from "../services/notifications/notificationService";
import { asString, asOptionalString } from "../lib/params";
import { createDriveFolder, getDriveFolderId } from "../lib/googleDrive";
import { recordStageEvent } from "../services/siteStage";
import { ensureSiteVendorJob } from "../services/siteVendorJob";
import { noticeAssigned } from "../services/vendorJobNotice";
import { siteFinished, orderPayment } from "../services/siteArchive";

export const sitesRouter = Router();

/** For routes that only load a child row: a vendor account may write only on its own vendor's sites. */
async function vendorOwnsSite(req: AuthenticatedRequest, siteId: string): Promise<boolean> {
  if (!req.auth!.vendorId) return true;
  const site = await prisma.site.findUnique({ where: { id: siteId }, select: { vendorId: true } });
  return site?.vendorId === req.auth!.vendorId;
}
sitesRouter.use(authenticate);

sitesRouter.get("/", requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const assignedToMe = asOptionalString(req.query.assigned_to) === "me";
  const where: Record<string, unknown> = {};
  // Archived sites are hidden from the normal list; ?archived=1 lists only archived ones.
  where.archivedAt = asOptionalString(req.query.archived) === "1" ? { not: null } : null;
  if (assignedToMe) where.assignedEngineerId = req.auth!.userId;
  if (req.auth!.customerId) where.order = { customerId: req.auth!.customerId };
  // Vendor isolation: a vendor's engineers only ever see sites assigned to their own vendor.
  if (req.auth!.vendorId) where.vendorId = req.auth!.vendorId;

  const sites = await prisma.site.findMany({
    where,
    include: {
      order: { include: { customer: true, product: true, lineItems: { include: { product: true } } } },
      currentStage: true,
      assignedEngineer: true,
      vendor: true,
      stageEvents: { orderBy: { createdAt: "desc" }, take: 1, include: { statusOption: true } },
    },
    orderBy: { updatedAt: "desc" },
  });

  // Order value is a commercially-sensitive field - a customer's own site record should never
  // expose it (Prisma's `include` returns every scalar field of the related Order by default,
  // so this has to be stripped explicitly rather than relying on the include shape).
  // A vendor gets the narrowed view (no order value, no customer details) - see lib/externalViews.ts.
  const payload = req.auth!.vendorId
    ? sites.map(vendorSiteView)
    : req.auth!.customerId
      ? sites.map((site) => ({ ...site, order: site.order ? { ...site.order, value: null } : site.order }))
      : sites;
  res.json(payload);
});

/** Customer Portal files (PO, site photos, formality documents, priority documents) for staff. Literal route, before /:id. */
sitesRouter.get("/portal-attachments/:attId/content", requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId) return res.status(403).json({ error: "Forbidden" });
  const a = await prisma.portalAttachment.findUnique({ where: { id: asString(req.params.attId) }, select: { storagePath: true, mimeType: true, siteId: true, orderId: true, fileName: true, kind: true } });
  if (!a) return res.status(404).json({ error: "Not found" });
  if (req.auth!.vendorId) {
    const site = a.siteId ? await prisma.site.findUnique({ where: { id: a.siteId }, select: { vendorId: true } }) : null;
    if (!site || site.vendorId !== req.auth!.vendorId || VENDOR_HIDDEN_ATTACHMENT_KINDS.includes(a.kind)) {
      return res.status(403).json({ error: "Forbidden" });
    }
  }
  res.setHeader("Content-Type", a.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", 'inline; filename="' + (a.fileName ?? "file") + '"');
  res.send(await getFile(a.storagePath));
});

sitesRouter.get("/:id/portal-attachments", requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId) return res.status(403).json({ error: "Forbidden" });
  const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, select: { id: true, orderId: true, vendorId: true } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  // Files linked to this site/order, plus documents shared by reference from another row of the same submission.
  const reqs = await prisma.siteDocumentRequirement.findMany({ where: { siteId: site.id, documentUrl: { startsWith: "portal-attachment:" } }, select: { documentUrl: true } });
  const sharedIds = reqs.map((r) => (r.documentUrl ?? "").slice("portal-attachment:".length));
  const items = await prisma.portalAttachment.findMany({
    where: { OR: [{ siteId: site.id }, { orderId: site.orderId, siteId: null }, ...(sharedIds.length ? [{ id: { in: sharedIds } }] : [])] },
    select: { id: true, kind: true, documentTypeKey: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  res.json({ items: req.auth!.vendorId ? items.filter((i) => !VENDOR_HIDDEN_ATTACHMENT_KINDS.includes(i.kind)) : items });
});

/** Staff edit of installation priority (any role that can change site status or manage orders). */
sitesRouter.patch("/:id/priority", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS, PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId) return res.status(403).json({ error: "Forbidden" });
  const body = req.body as { installPriority?: unknown; priorityReason?: unknown };
  const allowed = ["critical", "high", "normal", "low"];
  if (typeof body.installPriority !== "string" || !allowed.includes(body.installPriority)) return res.status(400).json({ error: "Invalid priority" });
  const reason = typeof body.priorityReason === "string" ? body.priorityReason.trim().slice(0, 400) : null;
  const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, select: { id: true, vendorId: true } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  const updated = await prisma.site.update({ where: { id: site.id }, data: { installPriority: body.installPriority, priorityReason: reason || null }, select: { id: true, installPriority: true, priorityReason: true } });
  res.json(updated);
});

sitesRouter.get("/:id", requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const siteId = asString(req.params.id);

  const detail = await prisma.site.findUnique({
    where: { id: siteId },
    include: {
      order: { include: { customer: true, product: true, lineItems: { include: { product: true }, orderBy: { createdAt: "asc" } } } },
      currentStage: true,
      assignedEngineer: true,
      vendor: true,
      stageEvents: {
        include: { stageDefinition: true, statusOption: true, createdBy: true },
        orderBy: { createdAt: "asc" },
      },
      photos: { include: { checkpoint: true, uploadedBy: true }, orderBy: { uploadedAt: "asc" } },
      pendingActions: { orderBy: { createdAt: "desc" } },
      contacts: { orderBy: { createdAt: "asc" } },
      documentRequirements: { include: { requirementType: true }, orderBy: { requirementType: { sequenceOrder: "asc" } } },
      recdDelivery: { include: { product: true } },
    },
  });
  if (!detail) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.customerId && detail.order.customerId !== req.auth!.customerId) {
    return res.status(403).json({ error: "Forbidden" });
  }
  if (req.auth!.vendorId && detail.vendorId !== req.auth!.vendorId) {
    return res.status(403).json({ error: "Forbidden" });
  }

  // See the matching note in GET "/" - strip the commercially-sensitive order value before
  // it ever reaches a customer-authenticated request.
  const payload = req.auth!.vendorId
    ? vendorSiteView(detail)
    : req.auth!.customerId
      ? { ...detail, order: { ...detail.order, value: null } }
      : detail;
  // Archive panel: finished flag for everyone on staff; payment state only for finance roles.
  const perms = req.auth!.permissions;
  const seesFinance = perms.has(PERMISSION_KEY.MANAGE_INVOICES) || perms.has(PERMISSION_KEY.VIEW_FINANCE_DASHBOARD);
  const archive = req.auth!.customerId
    ? undefined
    : {
        finished: await siteFinished(prisma, detail.id),
        payment: seesFinance ? await orderPayment(prisma, detail.orderId) : null,
      };
  res.json({ ...payload, archive });
});

/** Archive a finished site (Commissioned or Customer sign-off marked Done). Hides it from the Sites list. */
sitesRouter.post("/:id/archive", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId || req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, select: { id: true, archivedAt: true } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (site.archivedAt) return res.status(409).json({ error: "This site is already archived." });
  if (!(await siteFinished(prisma, site.id))) {
    return res.status(409).json({ error: "Only a finished site can be archived: mark Commissioned (or Customer sign-off) as Done first." });
  }
  const updated = await prisma.site.update({
    where: { id: site.id },
    data: { archivedAt: new Date(), archivedById: req.auth!.userId },
    select: { id: true, archivedAt: true },
  });
  res.json(updated);
});

sitesRouter.post("/:id/unarchive", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId || req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, select: { id: true, archivedAt: true } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (!site.archivedAt) return res.status(409).json({ error: "This site is not archived." });
  const updated = await prisma.site.update({ where: { id: site.id }, data: { archivedAt: null, archivedById: null }, select: { id: true, archivedAt: true } });
  res.json(updated);
});

/** Creates a sibling Order+Site for another RECD delivered to this same physical location -
 *  same address/companyName/vendor as this site, reset to the first stage, but its own
 *  orderNumber so it's tracked (and later invoiced/dispatched) independently. The alternative
 *  to POST /orders/:id/line-items, which instead adds the unit to this same order/site. */
sitesRouter.post("/:id/clone-order", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const parsed = cloneOrderForSiteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId }, include: { order: true } });
  if (!site) return res.status(404).json({ error: "Site not found" });

  const firstStage = await prisma.stageDefinition.findUniqueOrThrow({ where: { key: STAGE_KEY.ORDER_RECEIVED } });
  const orderNumber = `ORD-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

  const newOrder = await prisma.order.create({
    data: {
      orderNumber,
      customerId: site.order.customerId,
      productId: parsed.data.productId,
      quantity: parsed.data.quantity,
      salesEngineerId: req.auth!.userId,
      site: {
        create: {
          address: site.address,
          companyName: site.companyName,
          vendorId: site.vendorId,
          currentStageId: firstStage.id,
        },
      },
    },
    include: { site: true, product: true },
  });

  res.status(201).json(newOrder);
});

sitesRouter.post(
  "/:id/stage-events",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const parsed = createStageEventSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const site = await findSiteForStageEvent(asString(req.params.id));
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

    const result = await recordStageEvent(prisma, {
      siteId: site.id,
      stageDefinitionId: parsed.data.stageDefinitionId,
      statusOptionId: parsed.data.statusOptionId,
      comment: parsed.data.comment,
      photoUrl: parsed.data.photoUrl,
      userId: req.auth!.userId,
      reopen: parsed.data.reopen,
      postponedTo: parsed.data.postponedTo,
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error, code: result.code });
    const event = result.event;
    await notifyStageEvent(site, event);
    // Commissioned Done on a site whose order is already fully paid -> sign-off + archive.
    if (event.statusOption.key === "done") await closeSiteIfPaidSafe(prisma, site.id, req.auth!.userId);

    res.status(201).json(event);
  },
);

/**
 * Erection engineer confirms the exhaust hookup on-site. If it matches the plan, this just
 * records the confirmed value. If not, it escalates to the customer as a pending action
 * rather than being decided internally - see project notes on the exhaust-hookup escalation.
 */
sitesRouter.post(
  "/:id/confirm-exhaust-hookup",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const parsed = confirmExhaustHookupSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, include: { order: true } });
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

    if (parsed.data.matchesPlan) {
      const updated = await prisma.site.update({
        where: { id: site.id },
        data: { confirmedExhaustHookupType: parsed.data.confirmedExhaustHookupType },
      });
      return res.json({ site: updated, pendingAction: null });
    }

    const pendingAction = await prisma.pendingAction.create({
      data: {
        siteId: site.id,
        category: PENDING_ACTION_CATEGORY.CUSTOMER_APPROVAL,
        description:
          "The planned exhaust hookup doesn't work on-site. Please confirm: keep your existing exhaust filter, or remove it and replace with the RECD.",
        ownerType: "CUSTOMER",
        priority: "high",
      },
    });

    const customerContact = await prisma.user.findFirst({ where: { customerId: site.order.customerId } });
    if (customerContact) {
      await sendNotification({
        recipientId: customerContact.id,
        templateKey: "exhaust_hookup_approval_needed",
        data: { siteId: site.id, pendingActionId: pendingAction.id },
      });
    }

    res.status(201).json({ site, pendingAction });
  },
);

sitesRouter.post("/:id/photos", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const parsed = uploadSitePhotoSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  if (req.auth!.vendorId) {
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  }

  const photo = await prisma.sitePhoto.create({
    data: {
      siteId,
      checkpointId: parsed.data.checkpointId,
      photoUrl: parsed.data.photoUrl,
      caption: parsed.data.caption,
      uploadedById: req.auth!.userId,
    },
    include: { checkpoint: true },
  });
  res.status(201).json(photo);
});

/**
 * Set/update where the site actually is - address and/or GPS coordinates. Captured by
 * whoever can already change site status (typically the field engineer on-site), so the
 * office and the customer portal can show it on a map instead of just an address string.
 */
sitesRouter.post("/:id/location", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const parsed = updateSiteLocationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

  const updated = await prisma.site.update({
    where: { id: siteId },
    data: {
      address: parsed.data.address,
      gpsLat: parsed.data.gpsLat,
      gpsLng: parsed.data.gpsLng,
    },
  });
  res.json(updated);
});

/**
 * Assign (or clear) the external vendor responsible for a site - a management decision after
 * approving the vendor. Setting it is what scopes the site into that vendor's isolated view.
 */
sitesRouter.post("/:id/assign-vendor", requirePermission(PERMISSION_KEY.MANAGE_VENDORS), async (req: AuthenticatedRequest, res) => {
  const parsed = assignSiteVendorSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId }, include: { order: { include: { customer: true } } } });
  if (!site) return res.status(404).json({ error: "Site not found" });

  if (parsed.data.vendorId) {
    const vendor = await prisma.vendor.findUnique({ where: { id: parsed.data.vendorId } });
    if (!vendor) return res.status(400).json({ error: "Unknown vendor" });
    if (vendor.status !== VENDOR_STATUS.APPROVED) return res.status(400).json({ error: "Vendor is not approved" });
  }

  const data: Record<string, unknown> = { vendorId: parsed.data.vendorId };
  if (parsed.data.assignedEngineerId !== undefined) data.assignedEngineerId = parsed.data.assignedEngineerId;
  const newVendorId = parsed.data.vendorId && parsed.data.vendorId !== site.vendorId ? parsed.data.vendorId : null;

  // A newly given vendor also gets the site's job (vendor.zanf.org lists jobs), unless the site is finished or
  // already carries a live job of that vendor. Same transaction, so a site never lands with a vendor but no job.
  const { updated, job } = await prisma.$transaction(async (tx) => {
    const updated = await tx.site.update({
      where: { id: siteId },
      data,
      include: { vendor: true, assignedEngineer: true, currentStage: { select: { key: true } } },
    });
    const job = newVendorId ? await ensureSiteVendorJob(tx, { site: updated, vendorId: newVendorId, createdById: req.auth!.userId }) : null;
    return { updated, job };
  });

  if (job && newVendorId) {
    // The job notice names the site, so it replaces the "site assigned" e-mail.
    await noticeAssigned(newVendorId, job);
  } else if (newVendorId) {
    // Notify the vendor's engineers a new site landed in their queue - a newly-assigned vendor
    // (as opposed to a no-op re-save or a clear-to-unassigned) is the only case worth emailing.
    const vendorMembers = await prisma.user.findMany({ where: { vendorId: newVendorId } });
    await Promise.all(
      vendorMembers.map((member) =>
        sendNotification({
          recipientId: member.id,
          templateKey: "vendor_assigned_site",
          data: {
            orderNumber: site.order.orderNumber,
            customerName: site.order.customer.name,
            address: site.address,
          },
        }),
      ),
    );
  }

  res.json(updated);
});

/**
 * Update the site's own identity fields - end-client/site-owner name and address. Distinct
 * from POST /:id/location, which is field-captured GPS + address from the erection engineer;
 * this is office-side editing (e.g. after a bulk import) and doesn't touch gpsLat/gpsLng.
 */
sitesRouter.patch("/:id", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const parsed = updateSiteDetailsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

  const updated2 = await prisma.site.update({ where: { id: siteId }, data: parsed.data });
  res.json(updated2);
});

// ---------------------------------------------------------------------------
// Site contacts (multiple POCs per site)
// ---------------------------------------------------------------------------

sitesRouter.post("/:id/contacts", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const parsed = createSiteContactSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

  const contact = await prisma.siteContact.create({ data: { siteId, ...parsed.data } });
  res.status(201).json(contact);
});

sitesRouter.patch(
  "/:id/contacts/:contactId",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const parsed = updateSiteContactSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const contact = await prisma.siteContact.findUnique({ where: { id: asString(req.params.contactId) } });
    if (!contact || contact.siteId !== req.params.id) return res.status(404).json({ error: "Contact not found" });

    if (!(await vendorOwnsSite(req, contact.siteId))) return res.status(403).json({ error: "Forbidden" });

    const updated = await prisma.siteContact.update({ where: { id: contact.id }, data: parsed.data });
    res.json(updated);
  },
);

sitesRouter.delete(
  "/:id/contacts/:contactId",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const contact = await prisma.siteContact.findUnique({ where: { id: asString(req.params.contactId) } });
    if (!contact || contact.siteId !== req.params.id) return res.status(404).json({ error: "Contact not found" });

    if (!(await vendorOwnsSite(req, contact.siteId))) return res.status(403).json({ error: "Forbidden" });

    await prisma.siteContact.delete({ where: { id: contact.id } });
    res.status(204).send();
  },
);

// ---------------------------------------------------------------------------
// Document requirements (police verification, ESIC, insurance, PPE, ...)
// ---------------------------------------------------------------------------

/**
 * Bulk-set every document requirement for a site in one call - the admin UI renders all
 * requirement types as a table with a required yes/no toggle per row and saves the whole
 * table at once, rather than one request per checkbox.
 */
sitesRouter.put(
  "/:id/document-requirements",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const parsed = setSiteDocumentRequirementsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const siteId = asString(req.params.id);
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

    await prisma.$transaction(
      parsed.data.requirements.map((r) =>
        prisma.siteDocumentRequirement.upsert({
          where: { siteId_requirementTypeId: { siteId, requirementTypeId: r.requirementTypeId } },
          update: {
            required: r.required,
            status: r.status,
            documentUrl: r.documentUrl,
            notes: r.notes,
          },
          create: {
            siteId,
            requirementTypeId: r.requirementTypeId,
            required: r.required,
            status: r.status ?? undefined,
            documentUrl: r.documentUrl,
            notes: r.notes,
          },
        }),
      ),
    );

    const requirements = await prisma.siteDocumentRequirement.findMany({
      where: { siteId },
      include: { requirementType: true },
      orderBy: { requirementType: { sequenceOrder: "asc" } },
    });
    res.json(requirements);
  },
);

// ---------------------------------------------------------------------------
// RECD delivery tracking
// ---------------------------------------------------------------------------

sitesRouter.put("/:id/recd-delivery", requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS), async (req: AuthenticatedRequest, res) => {
  const parsed = upsertRecdDeliverySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const siteId = asString(req.params.id);
  const site = await prisma.site.findUnique({ where: { id: siteId } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

  const data = {
    productId: parsed.data.productId ?? undefined,
    quantity: parsed.data.quantity ?? undefined,
    deliveryStatus: parsed.data.deliveryStatus,
    statusNote: parsed.data.statusNote ?? undefined,
    priority: parsed.data.priority ?? undefined,
    expectedDate: parsed.data.expectedDate ? new Date(parsed.data.expectedDate) : undefined,
    actualDate: parsed.data.actualDate ? new Date(parsed.data.actualDate) : undefined,
  };

  const delivery = await prisma.recdDelivery.upsert({
    where: { siteId },
    update: data,
    create: { siteId, ...data },
    include: { product: true },
  });
  res.json(delivery);
});

// ---------------------------------------------------------------------------
// Google Drive folders (photographs + drawings)
// ---------------------------------------------------------------------------

/**
 * Creates the Photographs and Drawings subfolders for this site under the company Drive
 * account's parent folder (see lib/googleDrive.ts), named so they're identifiable in Drive
 * itself, and persists the folder id + webViewLink so the admin UI can link straight to
 * them. Safe to call once; calling again would create duplicate folders, so the UI only
 * shows the "create" action while the links are unset.
 */
sitesRouter.post(
  "/:id/drive-folders",
  requirePermission(PERMISSION_KEY.CHANGE_SITE_STATUS),
  async (req: AuthenticatedRequest, res) => {
    const siteId = asString(req.params.id);
    const site = await prisma.site.findUnique({ where: { id: siteId }, include: { order: { include: { customer: true } } } });
    if (!site) return res.status(404).json({ error: "Site not found" });
    if (req.auth!.vendorId && site.vendorId !== req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });

    let parentFolderId: string;
    try {
      parentFolderId = getDriveFolderId();
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : "Drive is not configured" });
    }

    const label = site.companyName || site.address || site.id;
    const siteFolder = await createDriveFolder(`${site.order.customer.name} - ${label}`, parentFolderId);
    const [photosFolder, drawingsFolder] = await Promise.all([
      createDriveFolder("Photographs", siteFolder.id),
      createDriveFolder("Drawings", siteFolder.id),
    ]);

    const updated = await prisma.site.update({
      where: { id: siteId },
      data: {
        photosDriveFolderId: photosFolder.id,
        photosDriveFolderUrl: photosFolder.webViewLink,
        drawingsDriveFolderId: drawingsFolder.id,
        drawingsDriveFolderUrl: drawingsFolder.webViewLink,
      },
    });
    res.status(201).json(updated);
  },
);

/** Customer Portal: which of the customer's locations this site belongs to (null = unassigned: only customer admins see it). */
sitesRouter.put("/:id/location", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  if (req.auth!.customerId || req.auth!.vendorId) return res.status(403).json({ error: "Forbidden" });
  const parsed = z.object({ customerLocationId: z.string().max(40).nullable() }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid request" });
  const site = await prisma.site.findUnique({ where: { id: asString(req.params.id) }, select: { id: true, order: { select: { customerId: true } } } });
  if (!site) return res.status(404).json({ error: "Site not found" });
  if (parsed.data.customerLocationId) {
    const l = await prisma.customerLocation.findFirst({ where: { id: parsed.data.customerLocationId, customerId: site.order.customerId, active: true }, select: { id: true } });
    if (!l) return res.status(400).json({ error: "Choose one of this customer's active locations" });
  }
  const u = await prisma.site.update({ where: { id: site.id }, data: { customerLocationId: parsed.data.customerLocationId }, select: { id: true, customerLocationId: true } });
  res.json(u);
});

// Per-site cost rollup for the Vendor Invoices feature: approved vendor-invoice allocations
// + the site's expense book + its purchase orders, so cost-vs-our-invoiced-revenue is visible
// on the site detail page. Only counts bill allocations whose bill has actually cleared
// approval (approved/partially_paid/paid) - an unverified upload shouldn't inflate site cost.
sitesRouter.get(
  "/:id/costs",
  requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS, PERMISSION_KEY.MANAGE_PURCHASE_ORDERS, PERMISSION_KEY.VIEW_FINANCE_DASHBOARD),
  // Costs are other suppliers' bills, expenses and POs: staff only.
  denyExternalAccounts,
  async (req: AuthenticatedRequest, res) => {
    const siteId = asString(req.params.id);
    const site = await prisma.site.findUnique({ where: { id: siteId } });
    if (!site) return res.status(404).json({ error: "Site not found" });

    const [allocations, expenses, purchaseOrders] = await Promise.all([
      prisma.billAllocation.findMany({
        where: { siteId, bill: { status: { in: ["approved", "partially_paid", "paid"] } } },
        include: {
          bill: { select: { id: true, billNumber: true, status: true, billDate: true, supplier: { select: { id: true, name: true } } } },
          invoice: { select: { id: true, invoiceNumber: true, docType: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.expense.findMany({ where: { siteId }, include: { category: { select: { label: true } } }, orderBy: { expenseDate: "desc" } }),
      prisma.purchaseOrder.findMany({ where: { siteId }, select: { id: true, poNumber: true, status: true, total: true, orderDate: true } }),
    ]);

    const { Prisma } = await import("@prisma/client");
    const allocationTotal = allocations.reduce((s, a) => s.plus(a.amount), new Prisma.Decimal(0));
    const expenseTotal = expenses.reduce((s, e) => s.plus(e.amount), new Prisma.Decimal(0));
    const poTotal = purchaseOrders.reduce((s, p) => s.plus(p.total), new Prisma.Decimal(0));

    res.json({
      billAllocations: allocations,
      expenses,
      purchaseOrders,
      totals: {
        billAllocations: allocationTotal,
        expenses: expenseTotal,
        purchaseOrders: poTotal,
        grandTotal: allocationTotal.plus(expenseTotal),
      },
    });
  },
);
