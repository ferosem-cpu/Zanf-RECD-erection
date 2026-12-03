/**
 * THE one place for vendor filters (plan section 5). Every /vendor/* route builds its Prisma `where`
 * from here, so isolation is never UI-only. A record outside the scope is answered with 404.
 * Mirrors services/portalScope.ts.
 */
import { WORK_ORDER_STATUS } from "@recd/shared";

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

/** Vendors never see staff drafts. */
export const jobWhere = (s: VendorScope) => ({ vendorId: s.vendorId, status: { not: WORK_ORDER_STATUS.DRAFT as string } });

export const siteWhere = (s: VendorScope) => ({ vendorId: s.vendorId });

/** Sites whose timeline the vendor may read: assigned to it, or carrying one of its visible jobs. */
export const timelineSiteWhere = (s: VendorScope) => ({ OR: [siteWhere(s), { workOrders: { some: jobWhere(s) } }] });
