import { Router } from "express";
import { prisma } from "../lib/prisma";
import { authenticate, type AuthenticatedRequest } from "../middleware/auth";
import { PAYMENT_METHOD, EXPENSE_CATEGORY_KEY, WORK_ORDER_TASK_TYPE } from "@recd/shared";

/**
 * Read-only lookups for every data-driven table (stages, status options, photo
 * checkpoints, roles). The whole point of modeling these as rows instead of
 * hardcoded enums is that client apps populate pickers from here - add a new
 * row in the database and it shows up everywhere with no app release.
 */
export const lookupsRouter = Router();
lookupsRouter.use(authenticate);

// Retired stages (active = false) are left out of pickers; ?all=1 returns them too (history views).
lookupsRouter.get("/stages", async (req, res) => {
  const all = req.query.all === "1" || req.query.all === "true";
  const stages = await prisma.stageDefinition.findMany({ where: all ? undefined : { active: true }, orderBy: { sequenceOrder: "asc" } });
  res.json(stages);
});

lookupsRouter.get("/status-options", async (req, res) => {
  const domain = typeof req.query.domain === "string" ? req.query.domain : "site_stage";
  const options = await prisma.statusOption.findMany({ where: { domain }, orderBy: { sequenceOrder: "asc" } });
  res.json(options);
});

lookupsRouter.get("/photo-checkpoints", async (_req, res) => {
  const checkpoints = await prisma.photoCheckpoint.findMany({ orderBy: { sequenceOrder: "asc" } });
  res.json(checkpoints);
});

lookupsRouter.get("/roles", async (_req, res) => {
  const roles = await prisma.role.findMany({ select: { id: true, key: true, name: true, description: true } });
  res.json(roles);
});

lookupsRouter.get("/products", async (_req, res) => {
  const products = await prisma.product.findMany({ orderBy: { model: "asc" } });
  res.json(products);
});

lookupsRouter.get("/expense-categories", async (_req, res) => {
  const categories = await prisma.expenseCategory.findMany({ orderBy: { sequenceOrder: "asc" } });
  res.json(categories);
});

lookupsRouter.get("/payment-methods", async (_req, res) => {
  res.json(Object.values(PAYMENT_METHOD));
});

lookupsRouter.get("/work-order-task-types", async (_req, res) => {
  res.json(Object.values(WORK_ORDER_TASK_TYPE));
});

lookupsRouter.get("/document-requirement-types", async (_req, res) => {
  const types = await prisma.documentRequirementType.findMany({ orderBy: { sequenceOrder: "asc" } });
  res.json(types);
});

/** Lightweight site/order/customer list for pickers - the Vendor Invoice allocations editor
 * (site + order + "link to my invoice" filtered by that order's customer) is the first
 * consumer, but this is generic enough for any future site/order picker. */
lookupsRouter.get("/sites", async (req: AuthenticatedRequest, res) => {
  // External accounts only ever see their own sites here (vendor: assigned to it; customer: its orders).
  const where = req.auth!.vendorId
    ? { vendorId: req.auth!.vendorId }
    : req.auth!.customerId
      ? { order: { customerId: req.auth!.customerId } }
      : undefined;
  const sites = await prisma.site.findMany({
    where,
    select: {
      id: true,
      address: true,
      companyName: true,
      order: { select: { id: true, orderNumber: true, customer: { select: { id: true, name: true } } } },
    },
    orderBy: { createdAt: "desc" },
  });
  res.json(sites);
});
