import { Router, type Response } from "express";
import {
  createWorkOrderSchema,
  updateWorkOrderSchema,
  PERMISSION_KEY,
  WORK_ORDER_STATUS,
  ROLE_KEY,
} from "@recd/shared";
import { prisma } from "../lib/prisma";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { send as sendNotification } from "../services/notifications/notificationService";
import { asOptionalString, asString } from "../lib/params";
import { narrowSiteInclude } from "../lib/externalViews";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";
import {
  assertAssigneeBelongs,
  assertJobVendor,
  claimSiteForVendor,
  JobRuleError,
  notifyVendorMembers,
} from "../services/vendorJobs";
import { VENDOR_MOVES } from "../services/vendorJobMoves";
import { fileView, sendVendorFile } from "../services/vendorFiles";
import { deleteFiles, getFile, putFile } from "../lib/portalStorage";

export const workOrdersRouter = Router();
workOrdersRouter.use(authenticate);

/** Best-effort notify: a provider failure must never roll back an already-committed write. */
async function notifySafely(args: Parameters<typeof sendNotification>[0]) {
  try {
    await sendNotification(args);
  } catch (err) {
    console.error("Notification failed", err);
  }
}

const include = {
  site: { include: { order: { include: { customer: true } } } },
  assignedTo: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  products: { include: { product: true } },
};

const managerInclude = { ...include, vendor: { select: { id: true, name: true } } };

/** Non-managers (field and vendor engineers) get the customer's name only - no contact details, no order value. */
const includeFor = (req: AuthenticatedRequest) =>
  canManageJobs(req) ? managerInclude : { ...include, site: narrowSiteInclude };

function canManageJobs(req: AuthenticatedRequest): boolean {
  return req.auth!.permissions.has(PERMISSION_KEY.MANAGE_WORK_ORDERS);
}

/** The vendor-portal fields are part of the manager view only. */
function viewFor(req: AuthenticatedRequest, workOrder: Record<string, unknown>) {
  if (canManageJobs(req)) return workOrder;
  const { vendorId: _v, dueDate: _d, vendorNotes: _n, rfqId: _r, ...rest } = workOrder;
  return rest;
}

/** A vendor account never reaches another vendor's job through a stale assignee, nor a staff draft. */
function hiddenFromVendor(req: AuthenticatedRequest, workOrder: { vendorId?: string | null; status?: string }): boolean {
  const mine = req.auth!.vendorId;
  if (!mine || !workOrder.vendorId) return false;
  return workOrder.vendorId !== mine || workOrder.status === WORK_ORDER_STATUS.DRAFT;
}

/** Turns a broken job rule into its HTTP answer. */
function sendRuleError(res: Response, err: unknown): void {
  if (!(err instanceof JobRuleError)) throw err;
  res.status(err.status).json({ error: err.message });
}

const jobNotice = (w: { workOrderNumber: string; title: string }) => ({ workOrderNumber: w.workOrderNumber, title: w.title });

async function noticeAssigned(vendorId: string, w: { id: string; workOrderNumber: string; title: string; dueDate?: Date | null; site?: any }) {
  await notifyVendorMembers(prisma, sendNotification, vendorId, "vendor_job_assigned", {
    ...jobNotice(w),
    siteName: w.site?.companyName || w.site?.address || "",
    dueDate: w.dueDate ? new Date(w.dueDate).toISOString() : null,
  });
  await whatsappJobNotice(w.id);
}

/** WhatsApp "new job" to the vendor's engineers (skipped for drafts and when vendor WhatsApp is switched off). Best effort. */
async function whatsappJobNotice(workOrderId: string): Promise<void> {
  try {
    const { queueVendorJobNotice } = await import("../services/whatsappBridgeProd");
    await queueVendorJobNotice(workOrderId);
  } catch (err) { console.error("[vendor-wa] job notice failed", err instanceof Error ? err.name : "error"); }
}

workOrdersRouter.get(
  "/",
  requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS, PERMISSION_KEY.ACT_ASSIGNED_WORK_ORDERS),
  async (req: AuthenticatedRequest, res) => {
    const { userId, vendorId } = req.auth!;
    const filterVendor = asOptionalString(req.query.vendorId);
    // Managers/dispatchers see everything; field engineers see only work orders assigned to them.
    const filterSite = asOptionalString(req.query.siteId);
    const where = canManageJobs(req)
      ? { ...(filterVendor ? { vendorId: filterVendor } : {}), ...(filterSite ? { siteId: filterSite } : {}) }
      : vendorId
        ? { assignedToId: userId, OR: [{ vendorId: null }, { vendorId, status: { not: WORK_ORDER_STATUS.DRAFT } }] }
        : { assignedToId: userId };

    const workOrders = await prisma.workOrder.findMany({
      where,
      include: includeFor(req),
      orderBy: { createdAt: "desc" },
    });
    res.json(workOrders.map((w) => viewFor(req, w)));
  },
);

/** Approved vendors a job can be given to (managers need not hold manage_vendors). */
workOrdersRouter.get("/vendors", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), denyExternalAccounts, async (_req, res) => {
  res.json(await prisma.vendor.findMany({ where: { status: "approved" }, select: { id: true, name: true }, orderBy: { name: "asc" } }));
});

/** Field engineers a manager can assign a work order to. */
workOrdersRouter.get("/assignees", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), async (_req, res) => {
  const engineers = await prisma.user.findMany({
    where: {
      isActive: true,
      role: { key: { in: [ROLE_KEY.ERECTION_ENGINEER, ROLE_KEY.COMMISSIONING_ENGINEER, ROLE_KEY.SERVICE_TEAM] } },
    },
    select: { id: true, name: true, vendorId: true, role: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  res.json(engineers);
});

workOrdersRouter.get(
  "/:id",
  requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS, PERMISSION_KEY.ACT_ASSIGNED_WORK_ORDERS),
  async (req: AuthenticatedRequest, res) => {
    const id = asString(req.params.id);
    const workOrder = await prisma.workOrder.findUnique({ where: { id }, include: includeFor(req) });
    if (!workOrder) return res.status(404).json({ error: "Work order not found" });

    if (!canManageJobs(req) && (workOrder.assignedToId !== req.auth!.userId || hiddenFromVendor(req, workOrder))) {
      return res.status(403).json({ error: "This work order is not assigned to you" });
    }
    res.json(viewFor(req, workOrder));
  },
);

/** Photos and files on a job, staff side. */
workOrdersRouter.get("/:id/files", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), denyExternalAccounts, async (req, res) => {
  const files = await prisma.vendorFile.findMany({ where: { workOrderId: asString(req.params.id) }, orderBy: { createdAt: "asc" } });
  res.json(files.map(fileView));
});

workOrdersRouter.get("/:id/files/:fileId/content", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), denyExternalAccounts, async (req, res) => {
  const file = await prisma.vendorFile.findFirst({ where: { id: asString(req.params.fileId), workOrderId: asString(req.params.id) } });
  if (!file) return res.status(404).json({ error: "Not found" });
  await sendVendorFile({ put: putFile, get: getFile, remove: deleteFiles }, res, file);
});

/** Staff timeline of a job (status moves, vendor notes and photos). */
workOrdersRouter.get("/:id/events", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), denyExternalAccounts, async (req, res) => {
  const id = asString(req.params.id);
  if (!(await prisma.workOrder.findUnique({ where: { id }, select: { id: true } }))) return res.status(404).json({ error: "Work order not found" });
  const events = await prisma.workOrderEvent.findMany({
    where: { workOrderId: id },
    orderBy: { createdAt: "asc" },
    include: { actor: { select: { id: true, name: true, vendorId: true } } },
  });
  res.json(events);
});

workOrdersRouter.post("/", requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS), async (req: AuthenticatedRequest, res) => {
  const parsed = createWorkOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const site = await prisma.site.findUnique({ where: { id: parsed.data.siteId } });
  if (!site) return res.status(404).json({ error: "Site not found" });

  const { vendorId, assignedToId } = parsed.data;
  const workOrderNumber = `WO-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
  // A job given to a vendor or a person is live at once; otherwise it is a staff draft.
  const status = vendorId || assignedToId ? WORK_ORDER_STATUS.ASSIGNED : WORK_ORDER_STATUS.DRAFT;
  const data = {
    workOrderNumber,
    siteId: parsed.data.siteId,
    taskType: parsed.data.taskType,
    title: parsed.data.title,
    instructions: parsed.data.instructions,
    scheduledDate: parsed.data.scheduledDate ? new Date(parsed.data.scheduledDate) : undefined,
    assignedToId,
    vendorId,
    dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : undefined,
    vendorNotes: parsed.data.vendorNotes,
    status,
    createdById: req.auth!.userId,
    products: parsed.data.productIds?.length
      ? { create: parsed.data.productIds.map((productId) => ({ productId })) }
      : undefined,
  };

  let workOrder;
  try {
    if (vendorId) {
      await assertJobVendor(prisma, site, vendorId);
      if (assignedToId) await assertAssigneeBelongs(prisma, assignedToId, vendorId);
      workOrder = await prisma.$transaction(async (tx) => {
        await claimSiteForVendor(tx, site.id, vendorId);
        const created = await tx.workOrder.create({ data, include: managerInclude });
        await tx.workOrderEvent.create({
          data: { workOrderId: created.id, actorUserId: req.auth!.userId, kind: "status", toStatus: status },
        });
        return created;
      });
    } else {
      workOrder = await prisma.workOrder.create({ data, include: managerInclude });
    }
  } catch (err) {
    return sendRuleError(res, err);
  }

  if (vendorId) await noticeAssigned(vendorId, workOrder);
  if (workOrder.assignedToId) {
    await notifySafely({
      recipientId: workOrder.assignedToId,
      templateKey: "work_order_assigned",
      data: { workOrderNumber: workOrder.workOrderNumber, title: workOrder.title },
    });
  }

  res.status(201).json(workOrder);
});

workOrdersRouter.patch(
  "/:id",
  requirePermission(PERMISSION_KEY.MANAGE_WORK_ORDERS, PERMISSION_KEY.ACT_ASSIGNED_WORK_ORDERS),
  async (req: AuthenticatedRequest, res) => {
    const parsed = updateWorkOrderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const id = asString(req.params.id);
    const existing = await prisma.workOrder.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Work order not found" });

    const canManage = canManageJobs(req);
    // Field engineers may only touch work orders assigned to them, and may never reassign,
    // retitle, or reschedule - just move the status forward and record completion details.
    if (!canManage) {
      if (existing.assignedToId !== req.auth!.userId || hiddenFromVendor(req, existing)) {
        return res.status(403).json({ error: "This work order is not assigned to you" });
      }
      // A vendor job follows the same moves here as on vendor.zanf.org.
      if (existing.vendorId && parsed.data.status !== undefined && parsed.data.status !== existing.status && VENDOR_MOVES[existing.status] !== parsed.data.status) {
        return res.status(409).json({ error: "That status change is not allowed for this job now" });
      }
      if (
        parsed.data.title !== undefined ||
        parsed.data.instructions !== undefined ||
        parsed.data.taskType !== undefined ||
        parsed.data.scheduledDate !== undefined ||
        parsed.data.assignedToId !== undefined ||
        parsed.data.vendorId !== undefined ||
        parsed.data.dueDate !== undefined ||
        parsed.data.vendorNotes !== undefined
      ) {
        return res.status(403).json({ error: "You can only update status and completion details" });
      }
    }

    const data: Record<string, unknown> = {};
    if (parsed.data.title !== undefined) data.title = parsed.data.title;
    if (parsed.data.instructions !== undefined) data.instructions = parsed.data.instructions;
    if (parsed.data.taskType !== undefined) data.taskType = parsed.data.taskType;
    if (parsed.data.scheduledDate !== undefined) {
      data.scheduledDate = parsed.data.scheduledDate ? new Date(parsed.data.scheduledDate) : null;
    }
    if (canManage && parsed.data.assignedToId !== undefined) {
      data.assignedToId = parsed.data.assignedToId; // string to (re)assign, null to unassign
    }
    if (parsed.data.completionNotes !== undefined) data.completionNotes = parsed.data.completionNotes;
    if (parsed.data.completionPhotoUrl !== undefined) data.completionPhotoUrl = parsed.data.completionPhotoUrl;

    if (parsed.data.status !== undefined) {
      data.status = parsed.data.status;
      if (parsed.data.status === WORK_ORDER_STATUS.IN_PROGRESS && !existing.startedAt) {
        data.startedAt = new Date();
      }
      if (parsed.data.status === WORK_ORDER_STATUS.COMPLETED) {
        data.completedAt = new Date();
      }
    }

    // Vendor fields (managers only - refused above for everyone else).
    if (parsed.data.dueDate !== undefined) data.dueDate = parsed.data.dueDate ? new Date(parsed.data.dueDate) : null;
    if (parsed.data.vendorNotes !== undefined) data.vendorNotes = parsed.data.vendorNotes;
    const vendorId = parsed.data.vendorId !== undefined ? parsed.data.vendorId : existing.vendorId ?? null;
    const vendorChanged = vendorId !== (existing.vendorId ?? null);
    let claimSite = false;
    try {
      if (canManage && vendorChanged) {
        data.vendorId = vendorId;
        if (vendorId) {
          const site = await prisma.site.findUnique({ where: { id: existing.siteId }, select: { vendorId: true } });
          if (!site) return res.status(404).json({ error: "Site not found" });
          await assertJobVendor(prisma, site, vendorId);
          claimSite = true;
          if (data.status === undefined && existing.status === WORK_ORDER_STATUS.DRAFT) data.status = WORK_ORDER_STATUS.ASSIGNED;
        }
        // Whoever was assigned does not follow the job to a different vendor.
        if (parsed.data.assignedToId === undefined && existing.assignedToId && (vendorId || existing.vendorId)) data.assignedToId = null;
      }
      if (canManage && vendorId && typeof data.assignedToId === "string") await assertAssigneeBelongs(prisma, data.assignedToId, vendorId);
    } catch (err) {
      return sendRuleError(res, err);
    }

    const toStatus = typeof data.status === "string" && data.status !== existing.status ? data.status : null;
    const logEvent = !!(vendorId && (toStatus || vendorChanged));
    let workOrder;
    if (claimSite || logEvent) {
      try {
        workOrder = await prisma.$transaction(async (tx) => {
          if (claimSite) await claimSiteForVendor(tx, existing.siteId, vendorId!);
          const updated = await tx.workOrder.update({ where: { id }, data, include: includeFor(req) });
          if (logEvent) {
            await tx.workOrderEvent.create({
              data: { workOrderId: id, actorUserId: req.auth!.userId, kind: "status", fromStatus: existing.status, toStatus: toStatus ?? existing.status },
            });
          }
          return updated;
        });
      } catch (err) {
        return sendRuleError(res, err);
      }
    } else {
      workOrder = await prisma.workOrder.update({ where: { id }, data, include: includeFor(req) });
    }

    // Vendor notices: a new vendor hears "assigned"; otherwise a change staff made to the job.
    if (canManage) {
      if (vendorChanged) {
        if (vendorId) await noticeAssigned(vendorId, workOrder);
        if (existing.vendorId) await notifyVendorMembers(prisma, sendNotification, existing.vendorId, "vendor_job_updated", jobNotice(workOrder));
      } else if (vendorId && workOrder.status !== WORK_ORDER_STATUS.DRAFT) {
        const touched = ["dueDate", "vendorNotes", "title", "instructions", "scheduledDate"].some((k) => k in data) || !!toStatus;
        if (touched) await notifyVendorMembers(prisma, sendNotification, vendorId, "vendor_job_updated", jobNotice(workOrder));
        // A draft released to its vendor is, for the vendor, a newly assigned job.
        if (existing.status === WORK_ORDER_STATUS.DRAFT) await whatsappJobNotice(workOrder.id);
      }
    } else if (vendorId && toStatus) {
      const vendor = await prisma.vendor.findUnique({ where: { id: vendorId }, select: { name: true } });
      await notifySafely({
        recipientId: existing.createdById,
        templateKey: "staff_vendor_job_status",
        data: { workOrderNumber: workOrder.workOrderNumber, vendorName: vendor?.name ?? "", status: toStatus },
        channels: ["in_app"],
      });
    }

    if (canManage && typeof data.assignedToId === "string" && data.assignedToId !== existing.assignedToId) {
      await notifySafely({
        recipientId: data.assignedToId,
        templateKey: "work_order_assigned",
        data: { workOrderNumber: workOrder.workOrderNumber, title: workOrder.title },
      });
    }
    if (parsed.data.status === WORK_ORDER_STATUS.COMPLETED) {
      await notifySafely({
        recipientId: workOrder.createdById,
        templateKey: "work_order_completed",
        data: { workOrderNumber: workOrder.workOrderNumber, title: workOrder.title },
      });
    }

    res.json(viewFor(req, workOrder));
  },
);
