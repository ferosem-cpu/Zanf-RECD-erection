import { Router } from "express";
import { settledViaTaxInvoice, convertedTargetSelect } from "../services/proformaView";
import { closeSitesForInvoices, syncTaxInvoiceArchiveSafe } from "../services/paidSiteClose";
import { Prisma } from "@prisma/client";
import {
  PERMISSION_KEY,
  INVOICE_STATUS,
  PAYMENT_METHOD,
  FINANCE_DOC_TYPE,
  CREDIT_NOTE_STATUS,
  invoiceCreateSchema,
  invoiceUpdateSchema,
  invoiceCancelSchema,
  paymentCreateSchema,
  paymentUpdateSchema,
  INVOICE_DOC_TYPE,
} from "@recd/shared";
import { prisma } from "../lib/prisma";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { asString } from "../lib/params";
import { computeDocumentTotals } from "../services/taxCalc";
import { nextDocumentNumber, fiscalYearFor, istDateString } from "../services/documentNumber";
import { isPastDue } from "../services/ageing";
import { issuedCreditNoteTotal, netInvoiceTotal, deriveInvoiceStatus, recomputeInvoiceSettlement, settledFromAllocations } from "../services/settlement";

export const invoicesRouter = Router();
invoicesRouter.use(authenticate);

async function invoiceSummary(tx: Prisma.TransactionClient, id: string) {
  return tx.invoice.findUniqueOrThrow({
    where: { id },
    include: {
      customer: {
        select: {
          id: true, name: true, gstin: true, state: true, address: true,
          contacts: { select: { name: true, phone: true, email: true }, take: 1 },
        },
      },
      order: { select: { id: true, orderNumber: true } },
      quotation: { select: { id: true, quoteNumber: true } },
      sourceProforma: { select: { id: true, invoiceNumber: true, issueDate: true } },
      convertedTo: { select: convertedTargetSelect },
      lineItems: { orderBy: { sortOrder: "asc" } },
      // The legacy `payments` relation only shows payments still carrying THIS invoice's id
      // (true for the single-invoice sugar route, not for a payment split across invoices via
      // POST /payments) - paymentAllocations is the complete picture (Phase C) and is what the
      // settlement math and the payment-history display below both use.
      paymentAllocations: {
        orderBy: { createdAt: "desc" },
        include: {
          payment: {
            include: {
              allocations: { include: { invoice: { select: { id: true, invoiceNumber: true } } } },
            },
          },
        },
      },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, orderBy: { issueDate: "desc" } },
      editLogs: { orderBy: { editedAt: "desc" }, include: { editedBy: { select: { name: true } } } },
    },
  });
}

// Invoice status/outstanding math (issuedCreditNoteTotal, netInvoiceTotal, deriveInvoiceStatus,
// recomputeInvoiceSettlement) now lives in services/settlement.ts (Phase C) - moved there so
// routes/payments.ts and routes/credit-notes.ts share the same implementation instead of each
// route file keeping its own copy that could drift once a payment could span several invoices.

invoicesRouter.get("/", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const where: Record<string, unknown> = {};
  if (typeof req.query.docType === "string") where.docType = req.query.docType;
  if (typeof req.query.status === "string") where.status = req.query.status;
  if (typeof req.query.customerId === "string") where.customerId = req.query.customerId;
  // Invoice archive (cancelled ones, settled proformas): ?archived=0 hides archived invoices (the
  // Invoices page), ?archived=1 lists only them. Without the flag every invoice is returned, so
  // reports, payment and credit-note pickers are unchanged.
  if (req.query.archived === "1") where.archivedAt = { not: null };
  else if (req.query.archived === "0") where.archivedAt = null;

  const invoices = await prisma.invoice.findMany({
    where,
    include: {
      customer: { select: { id: true, name: true } },
      paymentAllocations: { select: { amount: true, payment: { select: { amount: true, tdsAmount: true } } } },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
      convertedTo: { select: convertedTargetSelect },
    },
    // Sort by invoice number (ascending) so the list follows the actual document sequence
    // (0001, 0002, ...) instead of createdAt - invoices entered together in one batch (e.g.
    // a data migration) can share the exact same createdAt timestamp, which made their
    // relative order arbitrary/undefined under a createdAt sort. Drafts (invoiceNumber is
    // a random "DRAFT-<uuid>" until issued) sort wherever their uuid falls, which is fine
    // since they don't have a real sequence position yet.
    orderBy: { invoiceNumber: "asc" },
  });

  const now = new Date();
  const rows = invoices.map((inv) => {
    const paid = settledFromAllocations(inv.paymentAllocations);
    const creditNoteTotal = inv.creditNotes.reduce((s, cn) => s.plus(cn.total), new Prisma.Decimal(0));
    const netTotal = netInvoiceTotal(new Prisma.Decimal(inv.total), creditNoteTotal);
    const balance = netTotal.minus(paid);
    // A converted proforma is settled through its tax invoice (services/proformaView.ts).
    const settledVia = inv.docType === INVOICE_DOC_TYPE.PROFORMA ? settledViaTaxInvoice(inv.convertedTo) : null;
    const overdue =
      !settledVia &&
      (inv.status === INVOICE_STATUS.ISSUED || inv.status === INVOICE_STATUS.PARTIALLY_PAID) &&
      isPastDue(inv.dueDate, now);
    return {
      ...inv,
      invoiceNumber: inv.status === INVOICE_STATUS.DRAFT ? `DRAFT-${inv.id}` : inv.invoiceNumber,
      amountPaid: settledVia ? settledVia.amountPaid : paid,
      creditNoteTotal,
      netTotal,
      balance: settledVia ? settledVia.balance : balance,
      overdue,
      settledVia,
      convertedTo: inv.convertedTo ? { id: inv.convertedTo.id, invoiceNumber: inv.convertedTo.invoiceNumber, status: inv.convertedTo.status } : null,
      paymentAllocations: undefined,
      creditNotes: undefined,
    };
  });
  res.json(rows);
});

invoicesRouter.post("/", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const parsed = invoiceCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const data = parsed.data;

  const company = await prisma.companySettings.findUnique({ where: { id: "singleton" } });
  const totals = computeDocumentTotals(
    data.lineItems.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, discountPct: l.discountPct, taxRatePct: l.taxRatePct })),
    company?.state,
    data.placeOfSupply,
  );

  const invoice = await prisma.invoice.create({
    data: {
      docType: data.docType,
      invoiceNumber: `DRAFT-${crypto.randomUUID()}`,
      customerId: data.customerId,
      orderId: data.orderId,
      quotationId: data.quotationId,
      status: INVOICE_STATUS.DRAFT,
      issueDate: data.issueDate ? new Date(data.issueDate) : new Date(),
      dueDate: data.dueDate ? new Date(data.dueDate) : null,
      placeOfSupply: data.placeOfSupply,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      cgstAmount: totals.cgstAmount,
      sgstAmount: totals.sgstAmount,
      igstAmount: totals.igstAmount,
      total: totals.total,
      notes: data.notes,
      terms: data.terms,
      createdById: req.auth!.userId,
      lineItems: {
        create: data.lineItems.map((l, i) => ({
          productId: l.productId,
          description: l.description,
          hsnCode: l.hsnCode,
          quantity: new Prisma.Decimal(String(l.quantity)),
          unitPrice: new Prisma.Decimal(String(l.unitPrice)),
          discountPct: new Prisma.Decimal(String(l.discountPct)),
          taxRatePct: new Prisma.Decimal(String(l.taxRatePct)),
          lineTotal: new Prisma.Decimal(String(l.quantity * l.unitPrice * (1 - l.discountPct / 100))).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
          sortOrder: i,
        })),
      },
    },
    include: { lineItems: true },
  });
  res.status(201).json(invoice);
});

invoicesRouter.get("/:id", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  let inv;
  try {
    inv = await invoiceSummary(prisma, id);
  } catch {
    return res.status(404).json({ error: "Invoice not found" });
  }
  const paid = settledFromAllocations(inv.paymentAllocations);
  const creditNoteTotal = inv.creditNotes.reduce((s, cn) => s.plus(cn.total), new Prisma.Decimal(0));
  const netTotal = netInvoiceTotal(new Prisma.Decimal(inv.total), creditNoteTotal);
  const now = new Date();
  const settledVia = inv.docType === INVOICE_DOC_TYPE.PROFORMA ? settledViaTaxInvoice(inv.convertedTo) : null;
  const overdue =
    !settledVia &&
    (inv.status === INVOICE_STATUS.ISSUED || inv.status === INVOICE_STATUS.PARTIALLY_PAID) &&
    isPastDue(inv.dueDate, now);
  res.json({
    ...inv,
    invoiceNumber: inv.status === INVOICE_STATUS.DRAFT ? `DRAFT-${inv.id}` : inv.invoiceNumber,
    amountPaid: settledVia ? settledVia.amountPaid : paid,
    creditNoteTotal,
    netTotal,
    balance: settledVia ? settledVia.balance : netTotal.minus(paid),
    overdue,
    settledVia,
    convertedTo: inv.convertedTo ? { id: inv.convertedTo.id, invoiceNumber: inv.convertedTo.invoiceNumber, status: inv.convertedTo.status } : null,
    // One row per PaymentAllocation touching this invoice (not per PaymentReceived) - a
    // payment split across several invoices shows up here once, with otherInvoices listing
    // where the rest of it went, so the amount shown always matches what actually settled
    // THIS invoice.
    payments: inv.paymentAllocations.map((a) => ({
      id: a.payment.id,
      allocationId: a.id,
      amount: a.amount,
      tdsAmount: a.payment.tdsAmount,
      tdsCertificateRef: a.payment.tdsCertificateRef,
      method: a.payment.method,
      reference: a.payment.reference,
      receivedDate: a.payment.receivedDate,
      notes: a.payment.notes,
      otherInvoices: a.payment.allocations
        .filter((other) => other.invoiceId !== inv.id)
        .map((other) => ({ id: other.invoice.id, invoiceNumber: other.invoice.invoiceNumber, amount: other.amount })),
    })),
    paymentAllocations: undefined,
  });
});

invoicesRouter.put("/:id", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const parsed = invoiceUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const data = parsed.data;

  const existing = await prisma.invoice.findUnique({
    where: { id },
    include: {
      lineItems: { orderBy: { sortOrder: "asc" } },
      payments: { select: { amount: true } },
      creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
      customer: { select: { name: true } },
    },
  });
  if (!existing) return res.status(404).json({ error: "Invoice not found" });
  // Cancelled invoices are a dead end (no payments allowed against them either); everything
  // else - including issued/paid - can be corrected. Corrections to a non-draft invoice are
  // logged to InvoiceEditLog below so the correction is visible, not a silent rewrite.
  if (existing.status === INVOICE_STATUS.CANCELLED) {
    return res.status(400).json({ error: "Cannot edit a cancelled invoice" });
  }

  const company = await prisma.companySettings.findUnique({ where: { id: "singleton" } });
  const newCustomer = data.customerId && data.customerId !== existing.customerId
    ? await prisma.customer.findUnique({ where: { id: data.customerId }, select: { name: true } })
    : null;

  const invoice = await prisma.$transaction(async (tx) => {
    // Recompute totals whenever line items OR place-of-supply changed (place of supply
    // determines CGST+SGST vs IGST, so it affects totals even without touching line items).
    // Otherwise reuse the invoice's existing line items/totals untouched.
    const placeOfSupplyChanged = data.placeOfSupply !== undefined && data.placeOfSupply !== existing.placeOfSupply;
    const effectiveLineItems = data.lineItems ?? existing.lineItems.map((l) => ({
      productId: l.productId ?? undefined,
      description: l.description,
      hsnCode: l.hsnCode ?? undefined,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unitPrice),
      discountPct: Number(l.discountPct),
      taxRatePct: Number(l.taxRatePct),
    }));

    let updateData: Prisma.InvoiceUpdateInput = {
      docType: data.docType,
      customer: data.customerId ? { connect: { id: data.customerId } } : undefined,
      order: data.orderId ? { connect: { id: data.orderId } } : undefined,
      quotation: data.quotationId ? { connect: { id: data.quotationId } } : undefined,
      issueDate: data.issueDate ? new Date(data.issueDate) : undefined,
      dueDate: data.dueDate ? new Date(data.dueDate) : existing.dueDate,
      placeOfSupply: data.placeOfSupply,
      notes: data.notes,
      terms: data.terms,
    };

    if (data.lineItems || placeOfSupplyChanged) {
      const totals = computeDocumentTotals(
        effectiveLineItems.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, discountPct: l.discountPct, taxRatePct: l.taxRatePct })),
        company?.state,
        data.placeOfSupply ?? existing.placeOfSupply,
      );
      updateData = {
        ...updateData,
        subtotal: totals.subtotal,
        discountAmount: totals.discountAmount,
        cgstAmount: totals.cgstAmount,
        sgstAmount: totals.sgstAmount,
        igstAmount: totals.igstAmount,
        total: totals.total,
      };
      if (data.lineItems) {
        await tx.invoiceLineItem.deleteMany({ where: { invoiceId: id } });
        updateData.lineItems = {
          create: data.lineItems.map((l, i) => ({
            productId: l.productId,
            description: l.description,
            hsnCode: l.hsnCode,
            quantity: new Prisma.Decimal(String(l.quantity)),
            unitPrice: new Prisma.Decimal(String(l.unitPrice)),
            discountPct: new Prisma.Decimal(String(l.discountPct)),
            taxRatePct: new Prisma.Decimal(String(l.taxRatePct)),
            lineTotal: new Prisma.Decimal(String(l.quantity * l.unitPrice * (1 - l.discountPct / 100))).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
            sortOrder: i,
          })),
        };
      }
      // Amounts changing after payments were already recorded means the paid-vs-total
      // relationship may have shifted (e.g. total raised above what was paid) - recomputed
      // below via recomputeInvoiceSettlement right after the update, rather than leaving a
      // stale "paid" status on an invoice whose corrected total is no longer fully covered.
    }

    let updated = await tx.invoice.update({ where: { id }, data: updateData, include: { lineItems: true } });
    if (data.lineItems || placeOfSupplyChanged) {
      const { status: recomputedStatus } = await recomputeInvoiceSettlement(tx, id);
      updateData.status = recomputedStatus;
      if (recomputedStatus !== updated.status) {
        updated = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { lineItems: true } });
      }
    }

    // Build a human-readable diff for the audit log - only for invoices that were already a
    // real document (issued/partially_paid/paid), and only fields that actually changed.
    if (existing.status !== INVOICE_STATUS.DRAFT) {
      const changes: string[] = [];
      if (newCustomer) changes.push(`Customer: ${existing.customer.name} -> ${newCustomer.name}`);
      if (data.issueDate && new Date(data.issueDate).getTime() !== existing.issueDate.getTime()) {
        changes.push(`Issue date: ${existing.issueDate.toISOString().slice(0, 10)} -> ${new Date(data.issueDate).toISOString().slice(0, 10)}`);
      }
      if (data.dueDate) {
        const newDue = new Date(data.dueDate).toISOString().slice(0, 10);
        const oldDue = existing.dueDate ? existing.dueDate.toISOString().slice(0, 10) : "none";
        if (newDue !== oldDue) changes.push(`Due date: ${oldDue} -> ${newDue}`);
      }
      if (data.placeOfSupply !== undefined && data.placeOfSupply !== existing.placeOfSupply) {
        changes.push(`Place of supply: ${existing.placeOfSupply ?? "none"} -> ${data.placeOfSupply}`);
      }
      if (data.notes !== undefined && data.notes !== existing.notes) changes.push("Notes updated");
      if (data.terms !== undefined && data.terms !== existing.terms) changes.push("Terms updated");
      if (data.lineItems) changes.push(`Line items updated (${data.lineItems.length} item${data.lineItems.length === 1 ? "" : "s"})`);
      if (new Prisma.Decimal(updated.total).toString() !== new Prisma.Decimal(existing.total).toString()) {
        changes.push(`Total: Rs ${new Prisma.Decimal(existing.total).toFixed(2)} -> Rs ${new Prisma.Decimal(updated.total).toFixed(2)}`);
      }
      if (updateData.status && updateData.status !== existing.status) {
        changes.push(`Status: ${existing.status} -> ${updateData.status}`);
      }
      if (changes.length > 0) {
        await tx.invoiceEditLog.create({
          data: { invoiceId: id, editedById: req.auth!.userId, summary: changes.join("; ") },
        });
      }
    }

    return updated;
  });
  // Changed line items can move a paid tax invoice back to partly paid (or the other way).
  await syncTaxInvoiceArchiveSafe(prisma, [id], req.auth!.userId);
  res.json(invoice);
});

/** "15 Oct 2026" - fixed en-GB style, IST, independent of server locale. */
export function formatDocDate(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}`;
}

/**
 * Convert an issued proforma into a DRAFT tax invoice (copy of customer, order, quotation,
 * place of supply, line items, discount, taxes, totals, terms). The tax invoice number is
 * allocated later by the normal POST /:id/issue step from the separate tax_invoice series.
 */
invoicesRouter.post("/:id/convert-to-tax", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  try {
    const created = await prisma.$transaction(async (tx) => {
      const src = await tx.invoice.findUnique({
        where: { id },
        include: { lineItems: { orderBy: { sortOrder: "asc" } }, convertedTo: { select: { id: true } } },
      });
      if (!src) throw Object.assign(new Error("Invoice not found"), { status: 404 });
      if (src.docType !== INVOICE_DOC_TYPE.PROFORMA) throw Object.assign(new Error("Only proforma invoices can be converted"), { status: 400 });
      if (src.status === INVOICE_STATUS.CANCELLED || src.cancelledAt) throw Object.assign(new Error("Cancelled proforma cannot be converted"), { status: 400 });
      if (src.status === INVOICE_STATUS.DRAFT) throw Object.assign(new Error("Issue the proforma before converting it"), { status: 400 });
      if (src.convertedTo) throw Object.assign(new Error("This proforma has already been converted"), { status: 409 });

      const ref = `Against Proforma Invoice ${src.invoiceNumber} dated ${formatDocDate(src.issueDate)}`;
      return tx.invoice.create({
        data: {
          docType: INVOICE_DOC_TYPE.TAX_INVOICE,
          invoiceNumber: `DRAFT-${crypto.randomUUID()}`,
          customerId: src.customerId,
          orderId: src.orderId,
          quotationId: src.quotationId,
          status: INVOICE_STATUS.DRAFT,
          issueDate: new Date(),
          dueDate: src.dueDate,
          placeOfSupply: src.placeOfSupply,
          subtotal: src.subtotal,
          discountAmount: src.discountAmount,
          cgstAmount: src.cgstAmount,
          sgstAmount: src.sgstAmount,
          igstAmount: src.igstAmount,
          total: src.total,
          notes: src.notes ? `${ref}\n\n${src.notes}` : ref,
          terms: src.terms,
          sourceProformaId: src.id,
          createdById: req.auth!.userId,
          lineItems: {
            create: src.lineItems.map((l) => ({
              productId: l.productId,
              description: l.description,
              hsnCode: l.hsnCode,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              discountPct: l.discountPct,
              taxRatePct: l.taxRatePct,
              lineTotal: l.lineTotal,
              sortOrder: l.sortOrder,
            })),
          },
        },
        include: { lineItems: true },
      });
    });
    res.status(201).json(created);
  } catch (e: any) {
    if (e?.status) return res.status(e.status).json({ error: e.message });
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return res.status(409).json({ error: "This proforma has already been converted" });
    }
    throw e;
  }
});

/**
 * Link an invoice to an order (or clear it). An invoice reaches its site only through its order,
 * and the invoice forms never had this field, so invoices raised without an order (e.g. the Ethen
 * batch converted on 2 Nov) showed "no tax invoice linked" on their site. The order must belong to
 * the invoice's customer. Linking a paid tax invoice can close its site (paidSiteClose.ts).
 */
invoicesRouter.put("/:id/order", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const raw = req.body?.orderId;
  if (raw !== null && (typeof raw !== "string" || raw.length === 0)) {
    return res.status(400).json({ error: "orderId must be an order id or null" });
  }
  const invoice = await prisma.invoice.findUnique({
    where: { id },
    select: { id: true, customerId: true, status: true, orderId: true, order: { select: { orderNumber: true } } },
  });
  if (!invoice) return res.status(404).json({ error: "Invoice not found" });
  if (invoice.status === INVOICE_STATUS.CANCELLED) return res.status(400).json({ error: "A cancelled invoice cannot be changed" });
  let orderNumber: string | null = null;
  if (raw !== null) {
    const order = await prisma.order.findUnique({ where: { id: raw }, select: { id: true, customerId: true, orderNumber: true } });
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (order.customerId !== invoice.customerId) return res.status(400).json({ error: "That order belongs to a different customer" });
    orderNumber = order.orderNumber;
  }
  if ((invoice.orderId ?? null) === (raw ?? null)) return res.json({ id, orderId: invoice.orderId, orderNumber });
  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({ where: { id }, data: { orderId: raw } });
    if (invoice.status !== INVOICE_STATUS.DRAFT) {
      await tx.invoiceEditLog.create({
        data: {
          invoiceId: id,
          editedById: req.auth!.userId,
          summary: `Order: ${invoice.order?.orderNumber ?? "none"} -> ${orderNumber ?? "none"}`,
        },
      });
    }
  });
  if (raw !== null) await closeSitesForInvoices(prisma, [id], req.auth!.userId);
  res.json({ id, orderId: raw, orderNumber });
});

/** Archive an invoice: a cancelled invoice, a fully paid tax invoice, or a proforma whose tax invoice is fully paid. */
invoicesRouter.post("/:id/archive", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const inv = await prisma.invoice.findUnique({
    where: { id },
    select: { id: true, docType: true, status: true, archivedAt: true, convertedTo: { select: convertedTargetSelect } },
  });
  if (!inv) return res.status(404).json({ error: "Invoice not found" });
  if (inv.archivedAt) return res.status(409).json({ error: "This invoice is already archived." });
  const settled = inv.docType === INVOICE_DOC_TYPE.PROFORMA ? settledViaTaxInvoice(inv.convertedTo) : null;
  const allowed =
    inv.status === INVOICE_STATUS.CANCELLED ||
    (inv.docType === INVOICE_DOC_TYPE.TAX_INVOICE && inv.status === INVOICE_STATUS.PAID) ||
    (settled != null && settled.status === INVOICE_STATUS.PAID);
  if (!allowed) {
    return res.status(409).json({ error: "Only a cancelled invoice, a fully paid tax invoice, or a proforma whose tax invoice is fully paid, can be archived." });
  }
  const updated = await prisma.invoice.update({ where: { id }, data: { archivedAt: new Date(), archivedById: req.auth!.userId }, select: { id: true, archivedAt: true } });
  res.json(updated);
});

invoicesRouter.post("/:id/unarchive", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const inv = await prisma.invoice.findUnique({ where: { id }, select: { id: true, archivedAt: true } });
  if (!inv) return res.status(404).json({ error: "Invoice not found" });
  if (!inv.archivedAt) return res.status(409).json({ error: "This invoice is not archived." });
  const updated = await prisma.invoice.update({ where: { id }, data: { archivedAt: null, archivedById: null }, select: { id: true, archivedAt: true } });
  res.json(updated);
});

invoicesRouter.post("/:id/issue", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const existing = await prisma.invoice.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ error: "Invoice not found" });
  if (existing.status !== INVOICE_STATUS.DRAFT) {
    return res.status(400).json({ error: "Only draft invoices can be issued" });
  }

  const docType = existing.docType === INVOICE_DOC_TYPE.TAX_INVOICE ? FINANCE_DOC_TYPE.TAX_INVOICE : FINANCE_DOC_TYPE.PROFORMA;
  // Optional user-chosen issue date (e.g. re-entering a tax invoice already raised by hand),
  // "YYYY-MM-DD", judged on IST calendar dates; defaults to now.
  const now = new Date();
  const today = istDateString(now);
  const rawDate = req.body?.issueDate;
  let issueDate = now;
  if (rawDate !== undefined && rawDate !== null && rawDate !== "") {
    if (typeof rawDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return res.status(400).json({ error: "issueDate must be YYYY-MM-DD" });
    }
    issueDate = new Date(`${rawDate}T00:00:00.000Z`);
    if (Number.isNaN(issueDate.getTime()) || issueDate.toISOString().slice(0, 10) !== rawDate) {
      return res.status(400).json({ error: "issueDate is not a valid date" });
    }
    if (rawDate > today) return res.status(400).json({ error: "Issue date cannot be in the future" });
    if (fiscalYearFor(issueDate) !== fiscalYearFor(now)) {
      return res.status(400).json({ error: `Issue date must be in the current financial year (${fiscalYearFor(now)})` });
    }
    if (existing.sourceProformaId) {
      const pi = await prisma.invoice.findUnique({ where: { id: existing.sourceProformaId }, select: { invoiceNumber: true, issueDate: true } });
      if (pi && rawDate < istDateString(pi.issueDate)) {
        return res.status(400).json({ error: `Issue date cannot be before proforma ${pi.invoiceNumber} (${istDateString(pi.issueDate)})` });
      }
    }
  }

  // Claim the draft, allocate the number and set it in ONE transaction: a second concurrent
  // Issue finds no draft row (count 0) and rolls back before touching the counter - no gap.
  let invoiceNumber: string;
  let invoice;
  try {
    invoice = await prisma.$transaction(async (tx) => {
      const claimed = await tx.invoice.updateMany({ where: { id, status: INVOICE_STATUS.DRAFT }, data: { status: INVOICE_STATUS.ISSUED } });
      if (claimed.count === 0) throw Object.assign(new Error("Invoice was already issued"), { status: 409 });
      invoiceNumber = await nextDocumentNumber(tx, docType, issueDate);
      return tx.invoice.update({
        where: { id },
        data: { invoiceNumber, issueDate },
        include: { customer: { select: { id: true, name: true, contacts: { select: { id: true } } } } },
      });
    });
  } catch (e: any) {
    if (e?.status === 409) return res.status(409).json({ error: e.message });
    throw e;
  }
  invoiceNumber = invoice.invoiceNumber;

  const contact = invoice.customer.contacts[0];
  if (contact) {
    try {
      const { send } = await import("../services/notifications/notificationService");
      await send({ recipientId: contact.id, templateKey: "invoice_issued", data: { invoiceNumber } });
    } catch (err) {
      console.error("Notification failed", err);
    }
  }
  res.json(invoice);
});

invoicesRouter.post("/:id/cancel", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const parsed = invoiceCancelSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const existing = await prisma.invoice.findUnique({
    where: { id },
    include: { payments: { select: { id: true } } },
  });
  if (!existing) return res.status(404).json({ error: "Invoice not found" });
  if (existing.status !== INVOICE_STATUS.DRAFT && existing.status !== INVOICE_STATUS.ISSUED) {
    return res.status(400).json({ error: "Only draft or issued invoices can be cancelled" });
  }
  if (existing.payments.length > 0) {
    return res.status(400).json({ error: "Cannot cancel an invoice that has payments recorded" });
  }

  const invoice = await prisma.invoice.update({
    where: { id },
    data: { status: INVOICE_STATUS.CANCELLED, cancelledAt: new Date(), cancelReason: parsed.data.reason },
  });
  res.json(invoice);
});

// Hard-delete a cancelled invoice - only when it was cancelled while still a draft (its
// invoiceNumber still "DRAFT-<uuid>", never a real sequential number from POST /:id/issue).
// A cancelled invoice that WAS issued keeps its real number and must stay undeletable forever -
// deleting it would leave a gap in India's GST-mandated sequential invoice numbering.
invoicesRouter.delete("/:id", requirePermission(PERMISSION_KEY.MANAGE_INVOICES), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const existing = await prisma.invoice.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ error: "Invoice not found" });
  if (existing.status !== INVOICE_STATUS.CANCELLED) {
    return res.status(400).json({ error: "Only a cancelled invoice can be deleted" });
  }
  if (!existing.invoiceNumber.startsWith("DRAFT-")) {
    return res.status(400).json({
      error: "Cannot delete an invoice that was issued a real invoice number - it must stay cancelled for the audit trail",
    });
  }

  await prisma.invoice.delete({ where: { id } });
  res.status(204).end();
});

invoicesRouter.post(
  "/:id/payments",
  requirePermission(PERMISSION_KEY.RECORD_PAYMENTS),
  async (req: AuthenticatedRequest, res) => {
    const id = asString(req.params.id);
    const parsed = paymentCreateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const data = parsed.data;

    const existing = await prisma.invoice.findUnique({
      where: { id },
      include: {
        payments: true,
        creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
        customer: { select: { id: true, name: true, contacts: { select: { id: true } } } },
      },
    });
    if (!existing) return res.status(404).json({ error: "Invoice not found" });
    if (existing.status === INVOICE_STATUS.CANCELLED) {
      return res.status(400).json({ error: "Cannot record payments against a cancelled invoice" });
    }
    if (existing.status === INVOICE_STATUS.DRAFT) {
      return res.status(400).json({ error: "Issue the invoice before recording a payment against it" });
    }
    const paidBefore = existing.payments.reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0));
    const cnTotal = existing.creditNotes.reduce((s, cn) => s.plus(cn.total), new Prisma.Decimal(0));
    const netTotal = netInvoiceTotal(new Prisma.Decimal(existing.total), cnTotal);
    const outstanding = netTotal.minus(paidBefore);
    const amount = new Prisma.Decimal(String(data.amount));
    const tdsAmount = data.tdsAmount !== undefined ? new Prisma.Decimal(String(data.tdsAmount)) : new Prisma.Decimal(0);
    if (amount.greaterThan(outstanding)) {
      return res.status(400).json({ error: "Payment exceeds the outstanding balance" });
    }

    const invoice = await prisma.$transaction(async (tx) => {
      const inv = await tx.invoice.findUniqueOrThrow({
        where: { id },
        include: { customer: { select: { id: true, name: true, contacts: { select: { id: true } } } } },
      });

      // Sugar route: this payment covers exactly this one invoice, so it gets a matching
      // full-amount PaymentAllocation alongside the legacy invoiceId - recomputeInvoiceSettlement
      // below is what actually derives the new status (from the allocation, not `amount` here).
      await tx.paymentReceived.create({
        data: {
          invoiceId: inv.id,
          customerId: inv.customerId,
          amount,
          tdsAmount,
          tdsCertificateRef: data.tdsCertificateRef,
          method: data.method,
          reference: data.reference,
          receivedDate: data.receivedDate ? new Date(data.receivedDate) : new Date(),
          notes: data.notes,
          recordedById: req.auth!.userId,
          allocations: { create: { invoiceId: inv.id, amount } },
        },
      });

      const { status: newStatus, outstanding: newOutstanding } = await recomputeInvoiceSettlement(tx, inv.id);
      const updated = await tx.invoice.update({
        where: { id: inv.id },
        data: { status: newStatus },
        include: { customer: { select: { id: true, name: true, contacts: { select: { id: true } } } } },
      });

      const contact = updated.customer.contacts[0];
      if (contact) {
        try {
          const { send } = await import("../services/notifications/notificationService");
          await send({
            recipientId: contact.id,
            templateKey: "payment_received",
            data: { invoiceNumber: updated.invoiceNumber, amount: amount.toString(), balance: newOutstanding.toString() },
          });
        } catch (err) {
          console.error("Notification failed", err);
        }
      }
      return updated;
    });
    // Fully paid + commissioned -> Customer sign-off Done + archive (services/paidSiteClose.ts).
    await closeSitesForInvoices(prisma, [invoice.id], req.auth!.userId);
    res.status(201).json(invoice);
  },
);

invoicesRouter.get("/:id/payments", requirePermission(PERMISSION_KEY.MANAGE_INVOICES, PERMISSION_KEY.RECORD_PAYMENTS), async (req: AuthenticatedRequest, res) => {
  const id = asString(req.params.id);
  const payments = await prisma.paymentReceived.findMany({
    where: { invoiceId: id },
    orderBy: { receivedDate: "desc" },
  });
  res.json(payments);
});

// Correct a previously-recorded payment (wrong amount, date, method, reference, etc.) - as
// distinct from POST /:id/payments, which only ever adds a new one. Recomputes the invoice's
// paid-vs-total status afterward (same as recording a new payment) and, since the invoice is
// necessarily non-draft by the time a payment exists against it, logs the correction to
// InvoiceEditLog - same audit-trail requirement as invoice field edits (see §47).
invoicesRouter.put(
  "/:id/payments/:paymentId",
  requirePermission(PERMISSION_KEY.RECORD_PAYMENTS),
  async (req: AuthenticatedRequest, res) => {
    const id = asString(req.params.id);
    const paymentId = asString(req.params.paymentId);
    const parsed = paymentUpdateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const data = parsed.data;

    const invoice = await prisma.invoice.findUnique({
      where: { id },
      include: {
        payments: true,
        creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } },
      },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    if (invoice.status === INVOICE_STATUS.CANCELLED) {
      return res.status(400).json({ error: "Cannot edit payments on a cancelled invoice" });
    }
    const payment = invoice.payments.find((p) => p.id === paymentId);
    if (!payment) return res.status(404).json({ error: "Payment not found" });

    // This legacy per-invoice endpoint only understands a single-invoice payment - once a
    // payment has been split across more than one invoice (or allocated elsewhere) it has to
    // be corrected via PATCH /payments/:id or its allocations instead (see routes/payments.ts).
    const allocationCount = await prisma.paymentAllocation.count({ where: { paymentId } });
    if (allocationCount > 1) {
      return res.status(400).json({ error: "This payment is split across multiple invoices - edit it from the Payments page instead" });
    }

    const otherPaid = invoice.payments.filter((p) => p.id !== paymentId).reduce((s, p) => s.plus(p.amount), new Prisma.Decimal(0));
    const newAmount = data.amount !== undefined ? new Prisma.Decimal(String(data.amount)) : new Prisma.Decimal(payment.amount);
    const cnTotal = invoice.creditNotes.reduce((s, cn) => s.plus(cn.total), new Prisma.Decimal(0));
    const netTotal = netInvoiceTotal(new Prisma.Decimal(invoice.total), cnTotal);
    if (otherPaid.plus(newAmount).greaterThan(netTotal)) {
      return res.status(400).json({ error: "This amount would exceed the invoice's net outstanding total" });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const updatedPayment = await tx.paymentReceived.update({
        where: { id: paymentId },
        data: {
          amount: data.amount !== undefined ? newAmount : undefined,
          method: data.method,
          reference: data.reference,
          receivedDate: data.receivedDate ? new Date(data.receivedDate) : undefined,
          notes: data.notes,
        },
      });
      // Keep the single allocation in sync with the corrected amount so settlement math
      // (which reads allocations, not PaymentReceived.amount directly) stays consistent.
      if (data.amount !== undefined) {
        await tx.paymentAllocation.updateMany({ where: { paymentId }, data: { amount: newAmount } });
      }

      const { status: newStatus } = await recomputeInvoiceSettlement(tx, id);
      const updatedInvoice = await tx.invoice.update({ where: { id }, data: { status: newStatus } });

      const changes: string[] = [];
      if (data.amount !== undefined && newAmount.toString() !== new Prisma.Decimal(payment.amount).toString()) {
        changes.push(`Payment amount: Rs ${new Prisma.Decimal(payment.amount).toFixed(2)} -> Rs ${newAmount.toFixed(2)}`);
      }
      if (data.method && data.method !== payment.method) changes.push(`Payment method: ${payment.method} -> ${data.method}`);
      if (data.reference !== undefined && data.reference !== payment.reference) changes.push("Payment reference updated");
      if (data.receivedDate) {
        const newDate = new Date(data.receivedDate).toISOString().slice(0, 10);
        const oldDate = payment.receivedDate.toISOString().slice(0, 10);
        if (newDate !== oldDate) changes.push(`Payment date: ${oldDate} -> ${newDate}`);
      }
      if (newStatus !== invoice.status) changes.push(`Status: ${invoice.status} -> ${newStatus}`);
      if (changes.length > 0) {
        await tx.invoiceEditLog.create({
          data: { invoiceId: id, editedById: req.auth!.userId, summary: changes.join("; ") },
        });
      }

      return updatedInvoice;
    });
    await closeSitesForInvoices(prisma, [id], req.auth!.userId);
    res.json(updated);
  },
);

// Remove a payment recorded in error entirely (as opposed to correcting its details above).
invoicesRouter.delete(
  "/:id/payments/:paymentId",
  requirePermission(PERMISSION_KEY.RECORD_PAYMENTS),
  async (req: AuthenticatedRequest, res) => {
    const id = asString(req.params.id);
    const paymentId = asString(req.params.paymentId);

    const invoice = await prisma.invoice.findUnique({
      where: { id },
      include: { payments: true, creditNotes: { where: { status: CREDIT_NOTE_STATUS.ISSUED }, select: { total: true } } },
    });
    if (!invoice) return res.status(404).json({ error: "Invoice not found" });
    const payment = invoice.payments.find((p) => p.id === paymentId);
    if (!payment) return res.status(404).json({ error: "Payment not found" });

    const allocationCount = await prisma.paymentAllocation.count({ where: { paymentId } });
    if (allocationCount > 1) {
      return res.status(400).json({ error: "This payment is split across multiple invoices - remove it from the Payments page instead" });
    }

    const updated = await prisma.$transaction(async (tx) => {
      // PaymentAllocation rows cascade-delete with the payment (onDelete: Cascade in schema).
      await tx.paymentReceived.delete({ where: { id: paymentId } });
      const { status: newStatus } = await recomputeInvoiceSettlement(tx, id);
      const updatedInvoice = await tx.invoice.update({ where: { id }, data: { status: newStatus } });
      await tx.invoiceEditLog.create({
        data: {
          invoiceId: id,
          editedById: req.auth!.userId,
          summary: `Payment removed: Rs ${new Prisma.Decimal(payment.amount).toFixed(2)} (${payment.method}, ${payment.receivedDate.toISOString().slice(0, 10)}); Status: ${invoice.status} -> ${newStatus}`,
        },
      });
      return updatedInvoice;
    });
    // A paid tax invoice that loses its payment comes back out of the archive.
    await syncTaxInvoiceArchiveSafe(prisma, [id], req.auth!.userId);
    res.json(updated);
  },
);
