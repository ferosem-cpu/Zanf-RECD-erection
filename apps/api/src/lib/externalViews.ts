/**
 * Response narrowing for external accounts on the EXISTING staff routes (plan section 2, slice 0).
 * A vendor engineer still uses app.zanf.org, so keys the admin UI iterates over are emptied, never removed.
 * The new /vendor/* routes do not use this file - they build allow-listed responses (services/vendorScope.ts).
 */
type Row = Record<string, any>;

/** A user row embedded in a response: id and name only (never passwordHash, e-mail or phone). */
export function briefUser<T extends Row | null | undefined>(u: T) {
  return u ? { id: u.id, name: u.name } : u;
}

const briefCustomer = (c: Row | null | undefined) => (c ? { id: c.id, name: c.name } : c);

/** What a vendor may know about the order behind one of its sites: no value, no customer details. */
export function vendorOrderView(order: Row | null | undefined) {
  if (!order) return order;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    orderDate: order.orderDate,
    promisedDeliveryDate: order.promisedDeliveryDate,
    plannedExhaustHookupType: order.plannedExhaustHookupType,
    quantity: order.quantity,
    productId: order.productId,
    product: order.product,
    lineItems: order.lineItems,
    value: null,
    customer: briefCustomer(order.customer),
  };
}

/** GET /sites and GET /sites/:id for a vendor account. */
export function vendorSiteView<T extends Row>(site: T): Row {
  const out: Row = { ...site, order: vendorOrderView(site.order) };
  if ("assignedEngineer" in site) out.assignedEngineer = briefUser(site.assignedEngineer);
  if (site.stageEvents) out.stageEvents = site.stageEvents.map((e: Row) => ("createdBy" in e ? { ...e, createdBy: briefUser(e.createdBy) } : e));
  if (site.photos) out.photos = site.photos.map((p: Row) => ("uploadedBy" in p ? { ...p, uploadedBy: briefUser(p.uploadedBy) } : p));
  // Q4: no on-site contact names or phones; pending actions are internal / customer-facing.
  if ("contacts" in site) out.contacts = [];
  if ("pendingActions" in site) out.pendingActions = [];
  return out;
}

/** Prisma include for the site -> order -> customer chain returned to non-managers (work orders, complaints). */
export const narrowSiteInclude = {
  include: {
    order: {
      select: {
        id: true,
        orderNumber: true,
        quantity: true,
        product: true,
        lineItems: { include: { product: true } },
        customer: { select: { id: true, name: true } },
      },
    },
  },
} as const;

/** PortalAttachment kinds a vendor must never open: the customer's purchase order carries prices. */
export const VENDOR_HIDDEN_ATTACHMENT_KINDS: string[] = ["po"];
