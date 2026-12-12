/** Tracker page for the daily customer WhatsApp summary (/whatsapp/digests): list recent drafts, edit a pending
 * draft's texts, approve (queues the customer messages) or skip. Super Admin with MANAGE_SETTINGS only, like the
 * WhatsApp sender mappings. Never returns another table's data; numbers are shown masked. */
import { Router, type RequestHandler } from "express";
import { PERMISSION_KEY, ROLE_KEY } from "@recd/shared";
import { authenticate, requirePermission, requireRole, type AuthenticatedRequest } from "../middleware/auth";
import { shownStatus, type ApprovalService, type DigestDraft, type DraftStore } from "../services/customerWaDigestApproval";

const mask = (p: string) => (p.length > 4 ? "•••• " + p.slice(-4) : "••••");
const view = (d: DigestDraft, now: Date) => ({
  id: d.id, customerName: d.customerName, day: d.day, code: d.code, status: shownStatus(d, now), expiresAt: d.expiresAt,
  decidedAt: d.decidedAt, decidedVia: d.decidedVia,
  recipients: d.recipients.map((r) => ({ userId: r.userId, name: r.name, scope: r.scope, phone: mask(r.phoneE164), text: r.text })),
});

const STATUS_OF: Record<string, number> = { not_found: 404, already_decided: 409, expired: 410, switched_off: 409, invalid: 400 };
const MESSAGE_OF: Record<string, string> = {
  not_found: "Summary not found.",
  already_decided: "This summary was already approved or skipped.",
  expired: "This summary has expired (8 PM), so it can no longer be sent.",
  switched_off: "The daily summary is switched off for this customer.",
  invalid: "Each message needs some text, up to 1500 characters.",
};

export function createCustomerWaDigestDraftsRouter(deps: {
  drafts: Pick<DraftStore, "listRecent">; approval: Pick<ApprovalService, "decide" | "edit">; sinceDay: () => string;
  authenticate?: RequestHandler; now?: () => Date;
}): Router {
  const now = () => (deps.now ?? (() => new Date()))();
  const router = Router();
  router.use(deps.authenticate ?? authenticate, requireRole(ROLE_KEY.SUPER_ADMIN), requirePermission(PERMISSION_KEY.MANAGE_SETTINGS));
  const fail = (res: Parameters<RequestHandler>[1], reason: string) => res.status(STATUS_OF[reason] ?? 400).json({ error: MESSAGE_OF[reason] ?? "Not possible.", code: reason });

  router.get("/drafts", async (_req, res) => {
    const t = now();
    res.json({ drafts: (await deps.drafts.listRecent(deps.sinceDay())).map((d) => view(d, t)) });
  });

  router.patch("/drafts/:id", async (req: AuthenticatedRequest, res) => {
    const list = Array.isArray(req.body?.recipients) ? req.body.recipients : null;
    if (!list || list.length === 0 || list.length > 50) return fail(res, "invalid");
    const texts = list.map((r: unknown) => ({ userId: String((r as { userId?: unknown })?.userId ?? ""), text: String((r as { text?: unknown })?.text ?? "") }));
    const r = await deps.approval.edit(String(req.params.id), texts);
    if (!r.ok) return fail(res, r.reason);
    res.json({ draft: view(r.draft, now()) });
  });

  router.post("/drafts/:id/approve", async (req: AuthenticatedRequest, res) => {
    const r = await deps.approval.decide(String(req.params.id), "approve", { via: "tracker", userId: req.auth!.userId });
    if (!r.ok) return fail(res, r.reason);
    res.json(r);
  });

  router.post("/drafts/:id/skip", async (req: AuthenticatedRequest, res) => {
    const r = await deps.approval.decide(String(req.params.id), "skip", { via: "tracker", userId: req.auth!.userId });
    if (!r.ok) return fail(res, r.reason);
    res.json(r);
  });

  return router;
}
