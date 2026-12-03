/**
 * /vendor RFQ and file routes (plan section 5). Mounted by createVendorPortalRouter, after its authentication and
 * vendor-scope middleware. A vendor sees its own invite, quote and files - never another vendor, an invite count
 * or an awarded amount.
 */
import type { Router, Response } from "express";
import { declineRfqSchema, QUOTE_STATUS, RFQ_STATUS, VENDOR_FILE_KIND, vendorQuoteSchema } from "@recd/shared";
import { asOptionalString, asString } from "../lib/params";
import { quotingOpen } from "../services/rfq";
import { fileWhere, jobWhere, quoteWhere, rfqWhere, siteWhere, type VendorScope } from "../services/vendorScope";
import { fileTooLarge, fileView, rawFileBody, sendVendorFile, storeVendorFile, type VendorStorage } from "../services/vendorFiles";
import { cityOf, type VendorPortalDeps, type VendorRequest } from "./vendorPortal";

class Closed extends Error {}
const CLOSED_MESSAGE = "This request for quote is no longer open";

const money = (v: unknown) => (v == null ? null : String(v));

const quoteView = (q: any) => ({
  id: q.id,
  amount: money(q.amount),
  gstPercent: money(q.gstPercent),
  notes: q.notes,
  validUntil: q.validUntil,
  leadTimeDays: q.leadTimeDays,
  status: q.status,
  revision: q.revision,
  submittedAt: q.submittedAt,
});

/** "awarded" / "not_awarded" from this vendor's own quote - never from the RFQ's winner field. */
const resultFor = (rfq: any, quote: any) =>
  rfq.status === RFQ_STATUS.AWARDED ? (quote?.status === QUOTE_STATUS.AWARDED ? "awarded" : "not_awarded") : null;

export function addVendorRfqRoutes(
  router: Router,
  deps: VendorPortalDeps & { storage: VendorStorage },
  send: (res: Response, body: unknown) => void,
): void {
  const db = deps.db;
  const now = deps.now ?? (() => new Date());
  const notFound = (res: Response) => void res.status(404).json({ error: "Not found" });

  const ownRfq = (req: VendorRequest) => db.rfq.findFirst({ where: { AND: [{ id: asString(req.params.id) }, rfqWhere(req.scope!)] } });
  const ownQuote = (client: any, scope: VendorScope, rfqId: string) => client.rfqQuote.findFirst({ where: { rfqId, ...quoteWhere(scope) } });
  const ownInvite = (scope: VendorScope, rfqId: string) => db.rfqInvite.findFirst({ where: { rfqId, vendorId: scope.vendorId } });

  /**
   * Inside a transaction: re-check the deadline against the row itself. The write also locks the RFQ row, so a
   * quote cannot slip in beside an award or a close.
   */
  async function holdOpen(tx: any, rfqId: string, at: Date) {
    const held = await tx.rfq.updateMany({ where: { id: rfqId, status: RFQ_STATUS.SENT, dueAt: { gt: at } }, data: { updatedAt: at } });
    if (!held.count) throw new Closed();
  }

  async function tellStaff(scope: VendorScope, rfq: any, revision: number) {
    try {
      const vendor = await db.vendor.findUnique({ where: { id: scope.vendorId }, select: { name: true } });
      // No amount in the notice: staff read it in the app.
      await deps.notify({
        recipientId: rfq.createdById,
        templateKey: "staff_quote_received",
        data: { rfqNumber: rfq.rfqNumber, vendorName: vendor?.name ?? "", revision },
        channels: ["in_app"],
      });
    } catch (err) {
      console.error("Quote notification failed", err);
    }
  }

  router.get("/rfqs", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const state = asOptionalString(req.query.state);
    const rfqs = await db.rfq.findMany({ where: rfqWhere(scope), orderBy: { dueAt: "desc" }, take: 200 });
    const ids = rfqs.map((r: any) => r.id);
    const [quotes, invites] = await Promise.all([
      db.rfqQuote.findMany({ where: { rfqId: { in: ids }, ...quoteWhere(scope) } }),
      db.rfqInvite.findMany({ where: { rfqId: { in: ids }, vendorId: scope.vendorId } }),
    ]);
    const at = now();
    const items = rfqs.map((r: any) => {
      const q = quotes.find((x: any) => x.rfqId === r.id);
      return {
        id: r.id,
        rfqNumber: r.rfqNumber,
        title: r.title,
        dueAt: r.dueAt,
        status: r.status,
        open: quotingOpen(r, at),
        declined: !!invites.find((i: any) => i.rfqId === r.id)?.declinedAt,
        mine: q ? { quoteStatus: q.status, amount: money(q.amount), revision: q.revision } : null,
        result: resultFor(r, q),
      };
    });
    send(res, { rfqs: state === "open" ? items.filter((i: any) => i.open) : state === "closed" ? items.filter((i: any) => !i.open) : items });
  });

  router.get("/rfqs/:id", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const rfq = await ownRfq(req);
    if (!rfq) return notFound(res);
    const quote = await ownQuote(db, scope, rfq.id);
    const [rfqSites, invite, staffFiles, myFiles, revisions] = await Promise.all([
      db.rfqSite.findMany({ where: { rfqId: rfq.id } }),
      ownInvite(scope, rfq.id),
      db.vendorFile.findMany({ where: { rfqId: rfq.id, vendorId: null, kind: VENDOR_FILE_KIND.RFQ_DOC }, orderBy: { createdAt: "asc" } }),
      db.vendorFile.findMany({ where: { rfqId: rfq.id, vendorId: scope.vendorId, kind: VENDOR_FILE_KIND.QUOTE_DOC }, orderBy: { createdAt: "asc" } }),
      quote ? db.rfqQuoteRevision.findMany({ where: { quoteId: quote.id }, orderBy: { revision: "desc" } }) : [],
    ]);
    const sites = await db.site.findMany({
      where: { id: { in: rfqSites.map((s: any) => s.siteId) } },
      select: { companyName: true, address: true, addressParts: true },
    });
    await db.rfqInvite.updateMany({ where: { rfqId: rfq.id, vendorId: scope.vendorId, firstViewedAt: null }, data: { firstViewedAt: now() } });
    send(res, {
      id: rfq.id,
      rfqNumber: rfq.rfqNumber,
      title: rfq.title,
      scope: rfq.scope,
      dueAt: rfq.dueAt,
      status: rfq.status,
      open: quotingOpen(rfq, now()),
      declined: !!invite?.declinedAt,
      sites: sites.map((s: any) => ({ companyName: s.companyName, address: s.address, city: cityOf(s.addressParts) })),
      files: staffFiles.map(fileView),
      mine: quote ? quoteView(quote) : null,
      myFiles: myFiles.map(fileView),
      revisions: revisions.map((r: any) => ({ revision: r.revision, amount: money(r.amount), gstPercent: money(r.gstPercent), notes: r.notes, createdAt: r.createdAt })),
      result: resultFor(rfq, quote),
    });
  });

  router.put("/rfqs/:id/quote", async (req: VendorRequest, res) => {
    const parsed = vendorQuoteSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    const scope = req.scope!;
    const rfq = await ownRfq(req);
    if (!rfq) return notFound(res);
    const at = now();
    if (!quotingOpen(rfq, at)) return void res.status(409).json({ error: CLOSED_MESSAGE });

    const { fileIds, ...q } = parsed.data;
    const myUploads = { id: { in: fileIds }, rfqId: rfq.id, vendorId: scope.vendorId, kind: VENDOR_FILE_KIND.QUOTE_DOC };
    if (fileIds.length && (await db.vendorFile.count({ where: myUploads })) !== new Set(fileIds).size) {
      return void res.status(400).json({ error: "Unknown attachment" });
    }
    const values = {
      amount: q.amount.toFixed(2),
      gstPercent: q.gstPercent == null ? null : q.gstPercent.toFixed(2),
      notes: q.notes ?? null,
      validUntil: q.validUntil ? new Date(q.validUntil) : null,
      leadTimeDays: q.leadTimeDays ?? null,
      status: QUOTE_STATUS.SUBMITTED,
      submittedById: scope.userId,
      submittedAt: at,
    };

    let saved: any;
    try {
      saved = await db.$transaction(async (tx: any) => {
        await holdOpen(tx, rfq.id, at);
        const existing = await ownQuote(tx, scope, rfq.id);
        const revision = existing ? existing.revision + 1 : 1;
        const quote = existing
          ? await tx.rfqQuote.update({ where: { id: existing.id }, data: { ...values, revision } })
          : await tx.rfqQuote.create({ data: { ...values, rfqId: rfq.id, vendorId: scope.vendorId, revision } });
        await tx.rfqQuoteRevision.create({
          data: { quoteId: quote.id, revision, amount: values.amount, gstPercent: values.gstPercent, notes: values.notes, submittedById: scope.userId },
        });
        if (fileIds.length) await tx.vendorFile.updateMany({ where: myUploads, data: { quoteId: quote.id } });
        // Quoting after declining puts the vendor back in.
        await tx.rfqInvite.updateMany({ where: { rfqId: rfq.id, vendorId: scope.vendorId }, data: { declinedAt: null, declineReason: null } });
        return quote;
      });
    } catch (err: any) {
      if (err instanceof Closed) return void res.status(409).json({ error: CLOSED_MESSAGE });
      if (err?.code === "P2002") return void res.status(409).json({ error: "Your quote was just saved from another screen. Refresh and try again." });
      throw err;
    }
    await tellStaff(scope, rfq, saved.revision);
    send(res, { mine: quoteView(saved) });
  });

  /** Withdraw and decline share the same gate; decline also withdraws a live quote. */
  async function backOut(req: VendorRequest, res: Response, decline: { reason: string | null } | null) {
    const scope = req.scope!;
    const rfq = await ownRfq(req);
    if (!rfq) return notFound(res);
    const at = now();
    if (!quotingOpen(rfq, at)) return void res.status(409).json({ error: CLOSED_MESSAGE });
    let withdrawn = 0;
    try {
      await db.$transaction(async (tx: any) => {
        await holdOpen(tx, rfq.id, at);
        withdrawn = (await tx.rfqQuote.updateMany({
          where: { rfqId: rfq.id, ...quoteWhere(scope), status: QUOTE_STATUS.SUBMITTED },
          data: { status: QUOTE_STATUS.WITHDRAWN },
        })).count;
        if (decline) {
          await tx.rfqInvite.updateMany({ where: { rfqId: rfq.id, vendorId: scope.vendorId }, data: { declinedAt: at, declineReason: decline.reason } });
        }
      });
    } catch (err) {
      if (err instanceof Closed) return void res.status(409).json({ error: CLOSED_MESSAGE });
      throw err;
    }
    if (!decline && !withdrawn) return void res.status(409).json({ error: "There is no submitted quote to withdraw" });
    send(res, { id: rfq.id, status: decline ? "declined" : QUOTE_STATUS.WITHDRAWN });
  }

  router.post("/rfqs/:id/withdraw", (req: VendorRequest, res) => backOut(req, res, null));
  router.post("/rfqs/:id/decline", (req: VendorRequest, res) => {
    const parsed = declineRfqSchema.safeParse(req.body ?? {});
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.flatten() });
    return backOut(req, res, { reason: parsed.data.reason ?? null });
  });

  // ---------- files ----------
  router.post("/uploads", rawFileBody, async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const kind = asOptionalString(req.query.kind) ?? "";
    const target: { workOrderId?: string; rfqId?: string } = {};
    if (kind === VENDOR_FILE_KIND.JOB_PHOTO || kind === VENDOR_FILE_KIND.STATUS_PHOTO) {
      const id = asOptionalString(req.query.jobId);
      const job = id ? await db.workOrder.findFirst({ where: { AND: [{ id }, jobWhere(scope)] }, select: { id: true } }) : null;
      if (!job) return notFound(res);
      target.workOrderId = job.id;
    } else if (kind === VENDOR_FILE_KIND.QUOTE_DOC) {
      const id = asOptionalString(req.query.rfqId);
      const rfq = id ? await db.rfq.findFirst({ where: { AND: [{ id }, rfqWhere(scope)] } }) : null;
      if (!rfq) return notFound(res);
      if (!quotingOpen(rfq, now())) return void res.status(409).json({ error: CLOSED_MESSAGE });
      target.rfqId = rfq.id;
    } else {
      return void res.status(400).json({ error: "Unknown file kind" });
    }
    const file = await storeVendorFile({ db, storage: deps.storage, now }, req, res, { vendorId: scope.vendorId, kind, userId: scope.userId, ...target });
    if (!file) return;
    if (kind === VENDOR_FILE_KIND.JOB_PHOTO) {
      await db.workOrderEvent.create({ data: { workOrderId: target.workOrderId, actorUserId: scope.userId, kind: "photo" } });
    }
    res.status(201);
    send(res, fileView(file));
  });

  /** Ties an own status photo to the stage event the same user just posted, on the same site as its job. */
  router.post("/files/:id/link", async (req: VendorRequest, res) => {
    const scope = req.scope!;
    const stageEventId = typeof req.body?.stageEventId === "string" ? req.body.stageEventId : "";
    if (!stageEventId) return void res.status(400).json({ error: "stageEventId is required" });
    const file = await db.vendorFile.findFirst({
      where: { id: asString(req.params.id), vendorId: scope.vendorId, kind: VENDOR_FILE_KIND.STATUS_PHOTO, uploadedByUserId: scope.userId },
    });
    if (!file) return notFound(res);
    const event = await db.siteStageEvent.findFirst({ where: { id: stageEventId, createdById: scope.userId }, select: { id: true, siteId: true } });
    if (!event) return notFound(res);
    if (!(await db.site.findFirst({ where: { AND: [{ id: event.siteId }, siteWhere(scope)] }, select: { id: true } }))) return notFound(res);
    if (!(await db.workOrder.findFirst({ where: { AND: [{ id: file.workOrderId, siteId: event.siteId }, jobWhere(scope)] }, select: { id: true } }))) {
      return notFound(res);
    }
    if (file.stageEventId && file.stageEventId !== event.id) return void res.status(409).json({ error: "This photo is already linked" });
    await db.vendorFile.update({ where: { id: file.id }, data: { stageEventId: event.id } });
    send(res, { id: file.id, stageEventId: event.id });
  });

  router.get("/files/:id/content", async (req: VendorRequest, res) => {
    const file = await db.vendorFile.findFirst({ where: { AND: [{ id: asString(req.params.id) }, fileWhere(req.scope!)] } });
    if (!file) return notFound(res);
    await sendVendorFile(deps.storage, res, file);
  });

  router.use(fileTooLarge);
}
