/**
 * /vendor/* - the API behind vendor.zanf.org (plan section 5). Every filter comes from services/vendorScope.ts,
 * every response is built field by field and passes lib/vendorProjection.ts. Out of scope = 404.
 * Dependency-injected so the isolation tests run on fakes. Status and voice updates are NOT here: vendor-web
 * uses the existing /sites/:id/stage-events and /sites/:id/voice-status/* routes, which check Site.vendorId.
 */
import { Router, type RequestHandler, type Response, type NextFunction } from "express";
import { PERMISSION_KEY, QUOTE_STATUS, RFQ_STATUS, WORK_ORDER_STATUS, vendorJobNoteSchema, vendorJobStatusSchema } from "@recd/shared";
import { requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { asString } from "../lib/params";
import { vendorSafe } from "../lib/vendorProjection";
import { VENDOR_MOVES } from "../services/vendorJobMoves";
import { addVendorRfqRoutes } from "./vendorRfqs";
import { addVendorBillRoutes, outstandingSummary } from "./vendorBills";
import { fileView } from "../services/vendorFiles";
import type { VendorStorage } from "../services/vendorFiles";
import { jobWhere, quoteWhere, rfqWhere, timelineSiteWhere, vendorScopeOf, VendorScopeError, type VendorScope } from "../services/vendorScope";

export interface VendorPortalDeps {
  authenticate: RequestHandler;
  db: any;
  notify: (args: { recipientId: string; templateKey: string; data: Record<string, unknown>; channels?: any }) => Promise<unknown>;
  now?: () => Date;
  storage: VendorStorage;
  /** Tests: make the output guard throw instead of stripping. */
  strict?: boolean;
}

export type VendorRequest = AuthenticatedRequest & { scope?: VendorScope };

export const PAGE_SIZE = 50;
const OPEN_STATUSES: string[] = [WORK_ORDER_STATUS.ASSIGNED, WORK_ORDER_STATUS.IN_PROGRESS];

const jobSelect = {
  id: true,
  workOrderNumber: true,
  title: true,
  taskType: true,
  status: true,
  scheduledDate: true,
  dueDate: true,
  site: {
    select: {
      id: true, companyName: true, address: true, addressParts: true, gpsLat: true, gpsLng: true, vendorId: true,
      currentStage: { select: { label: true } },
    },
  },
} as const;

export function cityOf(addressParts: unknown): string | null {
  const city = (addressParts as { city?: unknown } | null)?.city;
  return typeof city === "string" && city.trim() ? city.trim() : null;
}

export function siteCard(site: any) {
  return {
    id: site.id,
    companyName: site.companyName,
    address: site.address,
    city: cityOf(site.addressParts),
    gps: site.gpsLat != null && site.gpsLng != null ? { lat: Number(site.gpsLat), lng: Number(site.gpsLng) } : null,
  };
}

function jobView(job: any, scope: VendorScope) {
  return {
    id: job.id,
    workOrderNumber: job.workOrderNumber,
    title: job.title,
    taskType: job.taskType,
    status: job.status,
    scheduledDate: job.scheduledDate,
    dueDate: job.dueDate,
    site: { ...siteCard(job.site), currentStage: job.site.currentStage?.label ?? null },
    /** Status and voice updates are accepted only while the site is still this vendor's. */
    canPostSiteStatus: job.site.vendorId === scope.vendorId,
  };
}

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] || "Zan-F";

/** The vendor's own events, plus staff status changes. Another vendor's events never appear. */
function visibleEvents(events: any[], scope: VendorScope) {
  return events
    .filter((e) => e.actor.vendorId === scope.vendorId || (!e.actor.vendorId && e.kind === "status"))
    .map((e) => {
      const own = e.actor.vendorId === scope.vendorId;
      return {
        id: e.id,
        kind: e.kind,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        note: own ? e.note : null,
        by: firstName(e.actor.name),
        byOwnVendor: own,
        createdAt: e.createdAt,
      };
    });
}

export function createVendorPortalRouter(deps: VendorPortalDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const send = (res: Response, body: unknown, allow?: string[]) => res.json(vendorSafe(body, { strict: deps.strict, allow }));
  const notFound = (res: Response) => void res.status(404).json({ error: "Not found" });

  router.use(deps.authenticate, requirePermission(PERMISSION_KEY.USE_VENDOR_PORTAL), (req: VendorRequest, res: Response, next: NextFunction) => {
    try {
      req.scope = vendorScopeOf(req.auth);
      next();
    } catch (err) {
      if (!(err instanceof VendorScopeError)) throw err;
      res.status(err.status).json({ error: err.message });
    }
  });

  router.get("/me", async (req: VendorRequest, res) => {
    const [user, vendor] = await Promise.all([
      deps.db.user.findUnique({ where: { id: req.scope!.userId }, select: { id: true, name: true, email: true } }),
      deps.db.vendor.findUnique({ where: { id: req.scope!.vendorId }, select: { id: true, name: true, status: true } }),
    ]);
    send(res, {
      user: { id: user.id, name: user.name, email: user.email },
      vendor: { id: vendor.id, name: vendor.name, status: vendor.status },
    }, ["$.user.email"]);
  });

  router.get("/dashboard", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const open = { AND: [jobWhere(scope), { status: { in: OPEN_STATUSES } }] };
    const weekEnd = new Date(now().getTime() + 7 * 86400_000);
    const [openJobs, dueThisWeek, openRfqs, quotesSubmitted] = await Promise.all([
      deps.db.workOrder.count({ where: open }),
      // Includes overdue jobs: they need attention at least as much.
      deps.db.workOrder.count({ where: { AND: [...open.AND, { dueDate: { not: null, lte: weekEnd } }] } }),
      deps.db.rfq.findMany({ where: { AND: [rfqWhere(scope), { status: RFQ_STATUS.SENT, dueAt: { gt: now() } }] }, select: { id: true } }),
      deps.db.rfqQuote.count({ where: { ...quoteWhere(scope), status: QUOTE_STATUS.SUBMITTED } }),
    ]);
    const ids = openRfqs.map((r: any) => r.id);
    const [quoted, declined] = await Promise.all([
      deps.db.rfqQuote.findMany({ where: { rfqId: { in: ids }, ...quoteWhere(scope), status: QUOTE_STATUS.SUBMITTED }, select: { rfqId: true } }),
      deps.db.rfqInvite.findMany({ where: { rfqId: { in: ids }, vendorId: scope.vendorId, declinedAt: { not: null } }, select: { rfqId: true } }),
    ]);
    const answered = new Set([...quoted, ...declined].map((r: any) => r.rfqId));
    send(res, { openJobs, dueThisWeek, rfqsAwaitingQuote: ids.filter((id: string) => !answered.has(id)).length, quotesSubmitted,
      billsOutstanding: await outstandingSummary(deps.db, scope),
    });
  });

  router.get("/jobs", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
    const filter = status === "open" ? [{ status: { in: OPEN_STATUSES } }] : status ? [{ status }] : [];
    const jobs = await deps.db.workOrder.findMany({
      where: { AND: [jobWhere(scope), ...filter] },
      select: jobSelect,
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE + 1,
    });
    send(res, { page, hasMore: jobs.length > PAGE_SIZE, jobs: jobs.slice(0, PAGE_SIZE).map((j: any) => jobView(j, scope)) });
  });

  const ownJob = (req: VendorRequest, select: Record<string, unknown>) =>
    deps.db.workOrder.findFirst({ where: { AND: [{ id: asString(req.params.id) }, jobWhere(req.scope!)] }, select });

  router.get("/jobs/:id", async (req: VendorRequest, res) => {
    const job = await ownJob(req, {
      ...jobSelect,
      instructions: true,
      vendorNotes: true,
      products: { select: { product: { select: { name: true, model: true } } } },
      events: { orderBy: { createdAt: "asc" }, include: { actor: { select: { name: true, vendorId: true } } } },
    });
    if (!job) return notFound(res);
    const files = await deps.db.vendorFile.findMany({ where: { workOrderId: job.id, vendorId: req.scope!.vendorId }, orderBy: { createdAt: "asc" } });
    send(res, {
      ...jobView(job, req.scope!),
      instructions: job.instructions,
      vendorNotes: job.vendorNotes,
      products: job.products.map((p: any) => ({ name: p.product.name, model: p.product.model })),
      events: visibleEvents(job.events, req.scope!),
      files: files.map(fileView),
    });
  });

  router.post("/jobs/:id/status", async (req: VendorRequest, res) => {
    const parsed = vendorJobStatusSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const job = await ownJob(req, { id: true, status: true, startedAt: true, workOrderNumber: true, createdById: true });
    if (!job) return notFound(res);
    const to = parsed.data.status;
    if (VENDOR_MOVES[job.status] !== to) return void res.status(409).json({ error: "That status change is not allowed for this job now" });

    const at = now();
    const moved = await deps.db.$transaction(async (tx: any) => {
      // Guarded on the old status so two taps (or a staff cancel) cannot both win.
      const result = await tx.workOrder.updateMany({
        where: { AND: [{ id: job.id, status: job.status }, jobWhere(req.scope!)] },
        data: {
          status: to,
          ...(to === WORK_ORDER_STATUS.IN_PROGRESS && !job.startedAt ? { startedAt: at } : {}),
          ...(to === WORK_ORDER_STATUS.COMPLETED ? { completedAt: at } : {}),
        },
      });
      if (!result.count) return false;
      await tx.workOrderEvent.create({
        data: { workOrderId: job.id, actorUserId: req.scope!.userId, kind: "status", fromStatus: job.status, toStatus: to, note: parsed.data.note ?? null },
      });
      return true;
    });
    if (!moved) return void res.status(409).json({ error: "This job changed just now. Refresh and try again." });

    try {
      const vendor = await deps.db.vendor.findUnique({ where: { id: req.scope!.vendorId }, select: { name: true } });
      await deps.notify({
        recipientId: job.createdById,
        templateKey: "staff_vendor_job_status",
        data: { workOrderNumber: job.workOrderNumber, vendorName: vendor?.name ?? "", status: to },
        channels: ["in_app"],
      });
    } catch (err) {
      console.error("Vendor job status notification failed", err);
    }
    send(res, { id: job.id, status: to });
  });

  router.post("/jobs/:id/notes", async (req: VendorRequest, res) => {
    const parsed = vendorJobNoteSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const job = await ownJob(req, { id: true });
    if (!job) return notFound(res);
    const event = await deps.db.workOrderEvent.create({
      data: { workOrderId: job.id, actorUserId: req.scope!.userId, kind: "note", note: parsed.data.note },
    });
    res.status(201);
    send(res, { id: event.id, kind: "note", note: parsed.data.note });
  });

  router.get("/sites/:id/timeline", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const site = await deps.db.site.findFirst({
      where: { AND: [{ id: asString(req.params.id) }, timelineSiteWhere(scope)] },
      select: { id: true, companyName: true, address: true, addressParts: true, gpsLat: true, gpsLng: true, currentStage: { select: { label: true } } },
    });
    if (!site) return notFound(res);
    const events = await deps.db.siteStageEvent.findMany({
      where: { siteId: site.id },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true, comment: true, createdAt: true,
        stageDefinition: { select: { label: true } },
        statusOption: { select: { label: true } },
        createdBy: { select: { vendorId: true } },
      },
    });
    send(res, {
      site: { ...siteCard(site), currentStage: site.currentStage?.label ?? null },
      events: events.map((e: any) => {
        const author = e.createdBy?.vendorId ?? null;
        return {
          id: e.id,
          stage: e.stageDefinition.label,
          status: e.statusOption.label,
          // What a different vendor wrote while it had the site stays with that vendor and staff.
          comment: author && author !== scope.vendorId ? null : e.comment,
          createdAt: e.createdAt,
          byOwnVendor: author === scope.vendorId,
        };
      }),
    });
  });

  addVendorRfqRoutes(router, deps, send);
  addVendorBillRoutes(router, deps, send);

  return router;
}
