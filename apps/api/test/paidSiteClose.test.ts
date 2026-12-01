import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";
import { decideClose, closeSiteIfPaid, archiveSettledProformas } from "../src/services/paidSiteClose";
import { settledViaTaxInvoice } from "../src/services/proformaView";

test("decideClose: fully paid + finished -> sign-off and archive", () => {
  assert.equal(decideClose({ archived: false, paymentState: "paid", finished: true, signoffDone: false }), "closed");
  assert.equal(decideClose({ archived: false, paymentState: "paid", finished: true, signoffDone: true }), "archived_only");
});

test("decideClose: never closes unpaid, unlinked, unfinished or archived sites", () => {
  assert.equal(decideClose({ archived: false, paymentState: "unpaid", finished: true, signoffDone: false }), "not_paid");
  assert.equal(decideClose({ archived: false, paymentState: "no_invoice", finished: true, signoffDone: false }), "not_paid");
  assert.equal(decideClose({ archived: false, paymentState: "paid", finished: false, signoffDone: false }), "not_finished");
  assert.equal(decideClose({ archived: true, paymentState: "paid", finished: true, signoffDone: false }), "already_archived");
});

/** Fake Prisma for one site: Commissioned latest = Done, order with the given tax invoices. */
function fakeDb(opts: { invoices: { docType: string; status: string; invoiceNumber?: string }[]; commissioned: string; signoff?: string }) {
  const events: any[] = [];
  const siteUpdates: any[] = [];
  const stageRows = { commissioned: { id: "st-c", key: "commissioned", sequenceOrder: 11, label: "Commissioned" }, customer_signoff: { id: "st-s", key: "customer_signoff", sequenceOrder: 12, label: "Customer sign-off" } };
  const site: any = { id: "s1", orderId: "o1", archivedAt: null, currentStage: { sequenceOrder: 11 } };
  const evList = () => [
    ...(opts.signoff ? [{ stageDefinition: { key: "customer_signoff" }, statusOption: { key: opts.signoff } }] : []),
    { stageDefinition: { key: "commissioned" }, statusOption: { key: opts.commissioned } },
  ];
  const db: any = {
    site: {
      findUnique: async () => site,
      updateMany: async (a: any) => { siteUpdates.push(a.data); site.archivedAt = a.data.archivedAt; return { count: 1 }; },
      update: async (a: any) => { siteUpdates.push(a.data); return site; },
    },
    invoice: {
      findMany: async (a: any) =>
        a.where.status === "paid"
          ? opts.invoices.filter((i) => i.status === "paid" && i.docType === "tax_invoice").map((i) => ({ invoiceNumber: i.invoiceNumber }))
          : opts.invoices.map((i) => ({ docType: i.docType, status: i.status })),
    },
    stageDefinition: {
      findFirst: async () => stageRows.customer_signoff,
      findUnique: async (a: any) => (a.where.id === "st-s" ? stageRows.customer_signoff : stageRows.commissioned),
    },
    statusOption: {
      findFirst: async () => ({ id: "done" }),
      findUnique: async (a: any) => ({ id: a.where.id, key: a.where.id }),
    },
    siteStageEvent: {
      findMany: async () => evList(),
      findFirst: async () => (opts.signoff ? { statusOption: { key: opts.signoff } } : null),
      create: async (a: any) => { events.push(a.data); return { ...a.data, stageDefinition: stageRows.customer_signoff, statusOption: { key: "done" } }; },
    },
    $queryRaw: async () => [],
  };
  db.$transaction = async (fn: any) => fn(db);
  return { db, events, siteUpdates, site };
}

test("Kaynes case: tax invoice paid + commissioned -> Customer sign-off Done event and archived", async () => {
  const f = fakeDb({ invoices: [{ docType: "tax_invoice", status: "paid", invoiceNumber: "INV/2026-27/0007" }, { docType: "proforma", status: "issued" }], commissioned: "done" });
  assert.equal(await closeSiteIfPaid(f.db, "s1", "u1"), "closed");
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].stageDefinitionId, "st-s");
  assert.equal(f.events[0].statusOptionId, "done");
  assert.match(f.events[0].comment, /INV\/2026-27\/0007/);
  assert.ok(f.site.archivedAt instanceof Date);
});

test("already signed off -> archived without a duplicate sign-off update", async () => {
  const f = fakeDb({ invoices: [{ docType: "tax_invoice", status: "paid" }], commissioned: "done", signoff: "done" });
  assert.equal(await closeSiteIfPaid(f.db, "s1", "u1"), "archived_only");
  assert.equal(f.events.length, 0);
  assert.ok(f.site.archivedAt);
});

test("one tax invoice still part-paid -> nothing happens", async () => {
  const f = fakeDb({ invoices: [{ docType: "tax_invoice", status: "paid" }, { docType: "tax_invoice", status: "partially_paid" }], commissioned: "done" });
  assert.equal(await closeSiteIfPaid(f.db, "s1", "u1"), "not_paid");
  assert.equal(f.events.length, 0);
  assert.equal(f.site.archivedAt, null);
});

test("paid but still installing -> left open until Commissioned is Done", async () => {
  const f = fakeDb({ invoices: [{ docType: "tax_invoice", status: "paid" }], commissioned: "pending" });
  assert.equal(await closeSiteIfPaid(f.db, "s1", "u1"), "not_finished");
  assert.equal(f.site.archivedAt, null);
});

test("archiveSettledProformas archives only PIs whose tax invoice is paid", async () => {
  let where: any = null;
  const db: any = { invoice: { updateMany: async (a: any) => { where = a.where; return { count: 1 }; } } };
  assert.equal(await archiveSettledProformas(db, ["inv7"], "u1"), 1);
  assert.equal(where.docType, "proforma");
  assert.equal(where.archivedAt, null);
  assert.deepEqual(where.convertedTo.is.id, { in: ["inv7"] });
  assert.equal(where.convertedTo.is.status, "paid");
  assert.equal(await archiveSettledProformas(db, [], "u1"), 0);
});

test("converted PI is shown through its tax invoice; cancelled tax invoice -> PI shown as itself", () => {
  const D = (n: number) => new Prisma.Decimal(n);
  const v = settledViaTaxInvoice({
    id: "i7", invoiceNumber: "INV/2026-27/0007", status: "paid", total: D(53100),
    paymentAllocations: [{ amount: D(53100), payment: { amount: D(53100), tdsAmount: D(0) } }], creditNotes: [],
  });
  assert.ok(v);
  assert.equal(v!.amountPaid.toString(), "53100");
  assert.equal(v!.balance.toString(), "0");
  assert.equal(settledViaTaxInvoice({ id: "x", invoiceNumber: "INV/1", status: "cancelled", total: D(1), paymentAllocations: [], creditNotes: [] }), null);
  assert.equal(settledViaTaxInvoice(null), null);
});
