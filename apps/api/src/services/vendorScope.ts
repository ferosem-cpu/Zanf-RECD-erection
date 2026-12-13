/**
 * THE one place for vendor filters (plan section 5). Every /vendor/* route builds its Prisma `where`
 * from here, so isolation is never UI-only. A record outside the scope is answered with 404.
 * Mirrors services/portalScope.ts.
 */
import { BILL_STATUS, RFQ_STATUS, STAGE_KEY, VENDOR_FILE_KIND, WORK_ORDER_STATUS } from "@recd/shared";

export interface VendorScope {
  vendorId: string;
  userId: string;
}

export class VendorScopeError extends Error {
  readonly status = 403;
}

/** The caller's scope. Staff, customers and engineers without a vendor never get one. */
export function vendorScopeOf(auth: { userId: string; vendorId?: string | null; customerId?: string | null } | undefined): VendorScope {
  if (!auth?.vendorId || auth.customerId) throw new VendorScopeError("This area is only for vendor accounts");
  return { vendorId: auth.vendorId, userId: auth.userId };
}

/**
 * A finished site is the end of the vendor's work there: Commissioned or Customer sign-off (the business rule's
 * "closed", HANDOVER section 7), or archived. Vendors no longer see such a site or its jobs.
 */
export const FINISHED_SITE_STAGE_KEYS: string[] = [STAGE_KEY.COMMISSIONED, STAGE_KEY.CUSTOMER_SIGNOFF];
export const openSiteWhere = () => ({ archivedAt: null, currentStage: { key: { notIn: FINISHED_SITE_STAGE_KEYS } } });

/** Vendors never see staff drafts, nor jobs on a finished or archived site. */
export const jobWhere = (s: VendorScope) => ({ vendorId: s.vendorId, status: { not: WORK_ORDER_STATUS.DRAFT as string }, site: openSiteWhere() });

export const siteWhere = (s: VendorScope) => ({ vendorId: s.vendorId, ...openSiteWhere() });

/** Sites whose timeline the vendor may read: assigned to it, or carrying one of its visible jobs. */
export const timelineSiteWhere = (s: VendorScope) => ({ OR: [siteWhere(s), { workOrders: { some: jobWhere(s) } }] });

/** Only RFQs this vendor was invited to AND that were actually sent (a draft cancelled before sending stays hidden). */
export const rfqWhere = (s: VendorScope) => ({
  invites: { some: { vendorId: s.vendorId } },
  sentAt: { not: null },
  status: { in: [RFQ_STATUS.SENT, RFQ_STATUS.CLOSED, RFQ_STATUS.AWARDED, RFQ_STATUS.CANCELLED] as string[] },
});

export const quoteWhere = (s: VendorScope) => ({ vendorId: s.vendorId });

/** Own files, or staff documents on an RFQ the vendor can see. */
export const fileWhere = (s: VendorScope) => ({
  OR: [{ vendorId: s.vendorId }, { vendorId: null, kind: VENDOR_FILE_KIND.RFQ_DOC as string, rfq: rfqWhere(s) }],
});

/** Bills of the Supplier linked to this vendor (Supplier.vendorId). Deleted bills never show. */
export const billWhere = (s: VendorScope) => ({ supplier: { vendorId: s.vendorId }, status: { not: BILL_STATUS.DELETED as string } });

export const paymentWhere = (s: VendorScope) => ({ supplier: { vendorId: s.vendorId } });
