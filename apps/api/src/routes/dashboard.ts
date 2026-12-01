import { Router } from "express";
import { PERMISSION_KEY, COMPLAINT_STATUS, SITC_PHASE } from "@recd/shared";
import { prisma } from "../lib/prisma";
import { asOptionalString } from "../lib/params";
import { complaintListWhere } from "../lib/complaintScope";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { denyExternalAccounts } from "../middleware/denyExternalAccounts";

export const dashboardRouter = Router();
dashboardRouter.use(authenticate);

/** Owner/Admin and Management only. Phase and complaint counts; the two routes below list the records behind them. */
dashboardRouter.get("/", requirePermission(PERMISSION_KEY.VIEW_DASHBOARD), async (req: AuthenticatedRequest, res) => {
  const sites = await prisma.site.findMany({ select: { currentStage: { select: { phase: true } } } });
  const sitesByPhase: Record<string, number> = Object.fromEntries(Object.values(SITC_PHASE).map((p) => [p, 0]));
  for (const site of sites) sitesByPhase[site.currentStage.phase] += 1;

  const grouped = await prisma.complaint.groupBy({ by: ["status"], where: complaintListWhere(req.auth!), _count: { _all: true } });
  const complaintsByStatus: Record<string, number> = Object.fromEntries(
    Object.values(COMPLAINT_STATUS).map((s) => [s, 0]),
  );
  for (const row of grouped) complaintsByStatus[row.status] = row._count._all;

  res.json({ sitesByPhase, complaintsByStatus });
});

/** The sites counted in one phase card. Includes archived sites (the card counts them), flagged.
 *  Needs view_site_status too, as site records do everywhere else. */
dashboardRouter.get(
  "/sites",
  requirePermission(PERMISSION_KEY.VIEW_DASHBOARD),
  requirePermission(PERMISSION_KEY.VIEW_SITE_STATUS),
  denyExternalAccounts,
  async (req, res) => {
    const phase = Object.values(SITC_PHASE).find((p) => p === asOptionalString(req.query.phase));
    if (!phase) return res.status(400).json({ error: "Unknown phase" });
    const sites = await prisma.site.findMany({
      where: { currentStage: { phase } },
      select: {
        id: true, companyName: true, updatedAt: true, archivedAt: true,
        currentStage: { select: { label: true } },
        assignedEngineer: { select: { name: true } },
        vendor: { select: { name: true } },
        order: { select: { orderNumber: true, customer: { select: { name: true } } } },
      },
      orderBy: { updatedAt: "desc" },
    });
    res.json(
      sites.map((s) => ({
        id: s.id,
        siteName: s.companyName,
        orderNumber: s.order.orderNumber,
        customerName: s.order.customer.name,
        stage: s.currentStage.label,
        engineer: s.assignedEngineer?.name ?? null,
        vendor: s.vendor?.name ?? null,
        updatedAt: s.updatedAt,
        archived: s.archivedAt != null,
      })),
    );
  },
);

/** The complaints counted in one status, with the same scope as the complaint list. */
dashboardRouter.get("/complaints", requirePermission(PERMISSION_KEY.VIEW_DASHBOARD), denyExternalAccounts, async (req: AuthenticatedRequest, res) => {
  const status = Object.values(COMPLAINT_STATUS).find((s) => s === asOptionalString(req.query.status));
  if (!status) return res.status(400).json({ error: "Unknown status" });
  const complaints = await prisma.complaint.findMany({
    where: { ...complaintListWhere(req.auth!), status },
    select: {
      id: true, ticketNumber: true, category: true, severity: true, status: true, createdAt: true,
      assignedTo: { select: { name: true } },
      site: { select: { id: true, companyName: true, order: { select: { orderNumber: true, customer: { select: { name: true } } } } } },
    },
    orderBy: { createdAt: "desc" },
  });
  res.json(
    complaints.map((c) => ({
      id: c.id,
      ticketNumber: c.ticketNumber,
      category: c.category,
      severity: c.severity,
      status: c.status,
      createdAt: c.createdAt,
      assignedTo: c.assignedTo?.name ?? null,
      siteId: c.site?.id ?? null,
      siteName: c.site?.companyName ?? null,
      orderNumber: c.site?.order.orderNumber ?? null,
      customerName: c.site?.order.customer.name ?? null,
    })),
  );
});
