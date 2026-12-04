/**
 * Staff side of requests for quote (plan section 5): create, send, close, extend, cancel, compare and award.
 * Staff only (manage_rfqs, never an external account). Quote amounts are not payables and feed no finance figure.
 * Dependency-injected so tests run on fakes.
 */
import { Router, type RequestHandler, type Response } from "express";
import {
  awardRfqSchema, cancelRfqSchema, createRfqSchema, extendRfqSchema, updateRfqSchema,
  PERMISSION_KEY, QUOTE_STATUS, RFQ_STATUS, VENDOR_FILE_KIND, VENDOR_STATUS, WORK_ORDER_STATUS,
} from "@recd/shared";
import { requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";
import { asString } from "../lib/params";
import { awardable, nextRfqNumber } from "../services/rfq";
import { assertJobVendor, claimSiteForVendor, JobRuleError, notifyVendorMembers } from "../services/vendorJobs";
import { fileTooLarge, fileView, rawFileBody, sendVendorFile, storeVendorFile, type VendorStorage } from "../services/vendorFiles";

export interface RfqDeps {
  authenticate: RequestHandler;
  db: any;
  notify: (args: { recipientId: string; templateKey: string; data: Record<string, unknown> }) => Promise<unknown>;
  storage: VendorStorage;
  /** WhatsApp "new job" to the awarded vendor's engineers (best effort; omitted in tests). */
  jobWhatsapp?: (workOrderId: string) => Promise<unknown>;
  now?: () => Date;
}

/** A refusal raised inside a transaction, so the whole change rolls back. */
class RfqError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const refuse = (res: Response, err: unknown) => {
  if (!(err instanceof RfqError) && !(err instanceof JobRuleError)) throw err;
  res.status(err.status).json({ error: err.message });
};

export function createRfqRouter(deps: RfqDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const db = deps.db;
  router.use(deps.authenticate, requirePermission(PERMISSION_KEY.MANAGE_RFQS), denyExternalAccounts);

  const findRfq = async (req: AuthenticatedRequest) => {
    const rfq = await db.rfq.findUnique({ where: { id: asString(req.params.id) } });
    if (!rfq) throw new RfqError(404, "RFQ not found");
    return rfq;
  };

  async function checkVendors(vendorIds: string[]) {
    const ok = await db.vendor.findMany({ where: { id: { in: vendorIds }, status: VENDOR_STATUS.APPROVED }, select: { id: true } });
    if (ok.length !== vendorIds.length) throw new RfqError(400, "Only approved vendors can be invited");
  }
  async function checkSites(siteIds: string[]) {
    const ok = await db.site.findMany({ where: { id: { in: siteIds } }, select: { id: true } });
    if (ok.length !== siteIds.length) throw new RfqError(400, "Unknown site");
  }
  const futureDate = (iso: string) => {
    const date = new Date(iso);
    if (date.getTime() <= now().getTime()) throw new RfqError(400, "The quote deadline must be in the future");
    return date;
  };

  /** Tells every user of the invited (and not declined) vendors. */
  async function tellInvitees(rfqId: string, templateKey: string, data: (vendorId: string) => Record<string, unknown>) {
    const invites = await db.rfqInvite.findMany({ where: { rfqId, declinedAt: null } });
    await Promise.all(invites.map((i: any) => notifyVendorMembers(db, deps.notify, i.vendorId, templateKey, data(i.vendorId))));
  }

  router.get("/", async (_req, res) => {
    const rfqs = await db.rfq.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
    const ids = rfqs.map((r: any) => r.id);
    const [invites, quotes] = await Promise.all([
      db.rfqInvite.findMany({ where: { rfqId: { in: ids } }, select: { rfqId: true } }),
      db.rfqQuote.findMany({ where: { rfqId: { in: ids }, status: { not: QUOTE_STATUS.WITHDRAWN } }, select: { rfqId: true } }),
    ]);
    const count = (rows: any[], id: string) => rows.filter((r) => r.rfqId === id).length;
    res.json(rfqs.map((r: any) => ({
      id: r.id, rfqNumber: r.rfqNumber, title: r.title, status: r.status, dueAt: r.dueAt, createdAt: r.createdAt,
      invitedCount: count(invites, r.id), quoteCount: count(quotes, r.id),
    })));
  });

  /** Approved vendors for the invite picker (managers need not hold manage_vendors). */
  router.get("/vendors", async (_req, res) => {
    res.json(await db.vendor.findMany({ where: { status: VENDOR_STATUS.APPROVED }, select: { id: true, name: true }, orderBy: { name: "asc" } }));
  });

  router.get("/files/:fileId/content", async (req, res) => {
    const file = await db.vendorFile.findFirst({ where: { id: asString(req.params.fileId), rfqId: { not: null } } });
    if (!file) return void res.status(404).json({ error: "Not found" });
    await sendVendorFile(deps.storage, res, file);
  });

  /** Everything staff need to compare and award. */
  async function detail(rfq: any) {
    const [rfqSites, invites, quotes, files, jobs] = await Promise.all([
      db.rfqSite.findMany({ where: { rfqId: rfq.id } }),
      db.rfqInvite.findMany({ where: { rfqId: rfq.id } }),
      db.rfqQuote.findMany({ where: { rfqId: rfq.id } }),
      db.vendorFile.findMany({ where: { rfqId: rfq.id }, orderBy: { createdAt: "asc" } }),
      db.workOrder.findMany({ where: { rfqId: rfq.id }, select: { id: true, workOrderNumber: true, status: true } }),
    ]);
    const [sites, vendors, revisions] = await Promise.all([
      db.site.findMany({ where: { id: { in: rfqSites.map((s: any) => s.siteId) } }, select: { id: true, companyName: true, address: true } }),
      db.vendor.findMany({ where: { id: { in: invites.map((i: any) => i.vendorId) } }, select: { id: true, name: true } }),
      db.rfqQuoteRevision.findMany({ where: { quoteId: { in: quotes.map((q: any) => q.id) } }, orderBy: { revision: "asc" } }),
    ]);
    const vendorName = (id: string) => vendors.find((v: any) => v.id === id)?.name ?? "Vendor";
    return {
      ...rfq,
      sites: sites.map((s: any) => ({ id: s.id, companyName: s.companyName, address: s.address })),
      invites: invites.map((i: any) => ({ ...i, vendorName: vendorName(i.vendorId) })),
      quotes: quotes.map((q: any) => ({ ...q, vendorName: vendorName(q.vendorId), revisions: revisions.filter((r: any) => r.quoteId === q.id) })),
      files: files.map((f: any) => ({ ...fileView(f), vendorId: f.vendorId, quoteId: f.quoteId })),
      jobs: jobs.map((j: any) => ({ id: j.id, workOrderNumber: j.workOrderNumber, status: j.status })),
    };
  }

  router.get("/:id", async (req: AuthenticatedRequest, res) => {
    try {
      res.json(await detail(await findRfq(req)));
    } catch (err) { refuse(res, err); }
  });

  router.post("/", async (req: AuthenticatedRequest, res) => {
    const parsed = createRfqSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const { title, scope, dueAt } = parsed.data;
    const siteIds = [...new Set(parsed.data.siteIds)];
    const vendorIds = [...new Set(parsed.data.vendorIds)];
    try {
      const due = futureDate(dueAt);
      await checkVendors(vendorIds);
      await checkSites(siteIds);
      const rfq = await db.$transaction(async (tx: any) => {
        const created = await tx.rfq.create({
          data: { rfqNumber: await nextRfqNumber(tx, now()), title, scope, dueAt: due, status: RFQ_STATUS.DRAFT, createdById: req.auth!.userId },
        });
        await tx.rfqSite.createMany({ data: siteIds.map((siteId) => ({ rfqId: created.id, siteId })) });
        await tx.rfqInvite.createMany({ data: vendorIds.map((vendorId) => ({ rfqId: created.id, vendorId })) });
        return created;
      });
      res.status(201).json(await detail(rfq));
    } catch (err) { refuse(res, err); }
  });

  router.patch("/:id", async (req: AuthenticatedRequest, res) => {
    const parsed = updateRfqSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const { title, scope, dueAt } = parsed.data;
    const siteIds = parsed.data.siteIds && [...new Set(parsed.data.siteIds)];
    const vendorIds = parsed.data.vendorIds && [...new Set(parsed.data.vendorIds)];
    try {
      const rfq = await findRfq(req);
      if (rfq.status !== RFQ_STATUS.DRAFT) throw new RfqError(409, "Only a draft RFQ can be edited");
      const data = { title, scope, dueAt: dueAt ? futureDate(dueAt) : undefined };
      if (vendorIds) await checkVendors(vendorIds);
      if (siteIds) await checkSites(siteIds);
      const updated = await db.$transaction(async (tx: any) => {
        if (siteIds) {
          await tx.rfqSite.deleteMany({ where: { rfqId: rfq.id } });
          await tx.rfqSite.createMany({ data: siteIds.map((siteId) => ({ rfqId: rfq.id, siteId })) });
        }
        if (vendorIds) {
          await tx.rfqInvite.deleteMany({ where: { rfqId: rfq.id } });
          await tx.rfqInvite.createMany({ data: vendorIds.map((vendorId) => ({ rfqId: rfq.id, vendorId })) });
        }
        return tx.rfq.update({ where: { id: rfq.id }, data });
      });
      res.json(await detail(updated));
    } catch (err) { refuse(res, err); }
  });

  /** Guarded status change: two staff acting at once cannot both win. */
  async function move(tx: any, rfq: any, data: Record<string, unknown>) {
    const result = await tx.rfq.updateMany({ where: { id: rfq.id, status: rfq.status }, data });
    if (!result.count) throw new RfqError(409, "This RFQ changed just now. Refresh and try again.");
  }

  router.post("/:id/send", async (req: AuthenticatedRequest, res) => {
    try {
      const rfq = await findRfq(req);
      if (rfq.status !== RFQ_STATUS.DRAFT) throw new RfqError(409, "Only a draft RFQ can be sent");
      futureDate(new Date(rfq.dueAt).toISOString());
      const invites = await db.rfqInvite.findMany({ where: { rfqId: rfq.id } });
      if (!invites.length) throw new RfqError(400, "Invite at least one vendor before sending");
      await checkVendors(invites.map((i: any) => i.vendorId));
      await move(db, rfq, { status: RFQ_STATUS.SENT, sentAt: now() });
      await tellInvitees(rfq.id, "vendor_rfq_invited", () => ({ rfqNumber: rfq.rfqNumber, title: rfq.title, dueAt: new Date(rfq.dueAt).toISOString() }));
      res.json({ id: rfq.id, status: RFQ_STATUS.SENT });
    } catch (err) { refuse(res, err); }
  });

  router.post("/:id/close", async (req: AuthenticatedRequest, res) => {
    try {
      const rfq = await findRfq(req);
      if (rfq.status !== RFQ_STATUS.SENT) throw new RfqError(409, "Only a sent RFQ can be closed");
      await move(db, rfq, { status: RFQ_STATUS.CLOSED, closedAt: now() });
      res.json({ id: rfq.id, status: RFQ_STATUS.CLOSED });
    } catch (err) { refuse(res, err); }
  });

  router.post("/:id/extend", async (req: AuthenticatedRequest, res) => {
    const parsed = extendRfqSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    try {
      const rfq = await findRfq(req);
      if (rfq.status !== RFQ_STATUS.SENT && rfq.status !== RFQ_STATUS.CLOSED) throw new RfqError(409, "Only a sent or closed RFQ can be extended");
      const due = futureDate(parsed.data.dueAt);
      if (due.getTime() <= new Date(rfq.dueAt).getTime()) throw new RfqError(400, "The new deadline must be later than the current one");
      await move(db, rfq, { status: RFQ_STATUS.SENT, dueAt: due, closedAt: null });
      await tellInvitees(rfq.id, "vendor_rfq_changed", () => ({ rfqNumber: rfq.rfqNumber, change: "extended" }));
      res.json({ id: rfq.id, status: RFQ_STATUS.SENT, dueAt: due });
    } catch (err) { refuse(res, err); }
  });

  router.post("/:id/cancel", async (req: AuthenticatedRequest, res) => {
    const parsed = cancelRfqSchema.safeParse(req.body ?? {});
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    try {
      const rfq = await findRfq(req);
      if (rfq.status === RFQ_STATUS.AWARDED || rfq.status === RFQ_STATUS.CANCELLED) throw new RfqError(409, `An ${rfq.status} RFQ cannot be cancelled`);
      await move(db, rfq, { status: RFQ_STATUS.CANCELLED, cancelReason: parsed.data.reason ?? null });
      // A draft was never shown to vendors.
      if (rfq.status !== RFQ_STATUS.DRAFT) await tellInvitees(rfq.id, "vendor_rfq_changed", () => ({ rfqNumber: rfq.rfqNumber, change: "cancelled" }));
      res.json({ id: rfq.id, status: RFQ_STATUS.CANCELLED });
    } catch (err) { refuse(res, err); }
  });

  router.post("/:id/award", async (req: AuthenticatedRequest, res) => {
    const parsed = awardRfqSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const { quoteId, createJob } = parsed.data;
    if (createJob && !req.auth!.permissions.has(PERMISSION_KEY.MANAGE_WORK_ORDERS)) {
      return void res.status(403).json({ error: "Creating a job needs permission to manage work orders" });
    }
    try {
      const rfq = await findRfq(req);
      const at = now();
      if (!awardable(rfq, at)) throw new RfqError(409, "Award is possible only after the RFQ is closed or its deadline has passed");
      const quote = await db.rfqQuote.findFirst({ where: { id: quoteId, rfqId: rfq.id, status: QUOTE_STATUS.SUBMITTED } });
      if (!quote) throw new RfqError(400, "Choose a submitted quote of this RFQ");
      await checkVendors([quote.vendorId]);

      let jobData: Record<string, unknown> | null = null;
      if (createJob) {
        if (!(await db.rfqSite.findFirst({ where: { rfqId: rfq.id, siteId: createJob.siteId } }))) throw new RfqError(400, "The job's site must be one of the RFQ's sites");
        const site = await db.site.findUnique({ where: { id: createJob.siteId }, select: { id: true, vendorId: true, companyName: true, address: true } });
        if (!site) throw new RfqError(400, "Unknown site");
        await assertJobVendor(db, site, quote.vendorId);
        jobData = {
          workOrderNumber: `WO-${at.getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`,
          siteId: site.id,
          taskType: createJob.taskType,
          title: createJob.title,
          dueDate: createJob.dueDate ? new Date(createJob.dueDate) : undefined,
          vendorId: quote.vendorId,
          rfqId: rfq.id,
          status: WORK_ORDER_STATUS.ASSIGNED,
          createdById: req.auth!.userId,
        };
      }

      const job = await db.$transaction(async (tx: any) => {
        await move(tx, rfq, { status: RFQ_STATUS.AWARDED, awardedQuoteId: quote.id, awardedAt: at, awardedById: req.auth!.userId });
        await tx.rfqQuote.update({ where: { id: quote.id }, data: { status: QUOTE_STATUS.AWARDED } });
        await tx.rfqQuote.updateMany({ where: { rfqId: rfq.id, id: { not: quote.id }, status: QUOTE_STATUS.SUBMITTED }, data: { status: QUOTE_STATUS.NOT_AWARDED } });
        if (!jobData) return null;
        await claimSiteForVendor(tx, jobData.siteId as string, quote.vendorId);
        const created = await tx.workOrder.create({ data: jobData });
        await tx.workOrderEvent.create({ data: { workOrderId: created.id, actorUserId: req.auth!.userId, kind: "status", toStatus: WORK_ORDER_STATUS.ASSIGNED } });
        return created;
      });

      // The result only: never the winner's name or any amount.
      await tellInvitees(rfq.id, "vendor_rfq_result", (vendorId) => ({ rfqNumber: rfq.rfqNumber, result: vendorId === quote.vendorId ? "awarded" : "not_awarded" }));
      if (job) {
        await notifyVendorMembers(db, deps.notify, quote.vendorId, "vendor_job_assigned", {
          workOrderNumber: job.workOrderNumber, title: job.title, siteName: "", dueDate: job.dueDate ? new Date(job.dueDate).toISOString() : null,
        });
        if (deps.jobWhatsapp) await deps.jobWhatsapp(job.id).catch(() => undefined);
      }
      res.json({ id: rfq.id, status: RFQ_STATUS.AWARDED, workOrderId: job?.id ?? null });
    } catch (err) { refuse(res, err); }
  });

  router.post("/:id/files", rawFileBody, async (req: AuthenticatedRequest, res) => {
    try {
      const rfq = await findRfq(req);
      if (rfq.status === RFQ_STATUS.AWARDED || rfq.status === RFQ_STATUS.CANCELLED) throw new RfqError(409, "This RFQ is finished");
      const file = await storeVendorFile({ db, storage: deps.storage, now }, req, res, { vendorId: null, kind: VENDOR_FILE_KIND.RFQ_DOC, rfqId: rfq.id, userId: req.auth!.userId });
      if (file) res.status(201).json(fileView(file));
    } catch (err) { refuse(res, err); }
  });

  router.use(fileTooLarge);
  return router;
}
