/**
 * Jobs given to an external vendor (plan section 5, "Job vs site"): a job may only be created for a vendor on a
 * site that is that vendor's or unassigned, so stage updates and voice status stay consistent.
 */
import { VENDOR_STATUS } from "@recd/shared";

export class JobRuleError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Throws unless `vendorId` may be given work on this site. */
export async function assertJobVendor(db: any, site: { vendorId: string | null }, vendorId: string): Promise<void> {
  const vendor = await db.vendor.findUnique({ where: { id: vendorId }, select: { status: true } });
  if (!vendor) throw new JobRuleError(400, "Unknown vendor");
  if (vendor.status !== VENDOR_STATUS.APPROVED) throw new JobRuleError(400, "Vendor is not approved");
  if (site.vendorId && site.vendorId !== vendorId) {
    const other = await db.vendor.findUnique({ where: { id: site.vendorId }, select: { name: true } });
    throw new JobRuleError(409, `Site is assigned to ${other?.name ?? "another vendor"}; reassign first`);
  }
}

/** A person named on a vendor job must be one of that vendor's users. */
export async function assertAssigneeBelongs(db: any, assignedToId: string, vendorId: string): Promise<void> {
  const user = await db.user.findUnique({ where: { id: assignedToId }, select: { vendorId: true } });
  if (user?.vendorId !== vendorId) throw new JobRuleError(400, "The assigned engineer does not belong to that vendor");
}

/**
 * Give an unassigned site to the job's vendor, inside the caller's transaction. Unlike
 * /sites/:id/assign-vendor it sends no "site assigned" notice - the job notice covers it.
 */
export async function claimSiteForVendor(tx: any, siteId: string, vendorId: string): Promise<void> {
  const claimed = await tx.site.updateMany({ where: { id: siteId, vendorId: null }, data: { vendorId } });
  if (claimed.count) return;
  const site = await tx.site.findUnique({ where: { id: siteId }, select: { vendorId: true } });
  if (site?.vendorId !== vendorId) throw new JobRuleError(409, "Site is assigned to another vendor; reassign first");
}

/** Best-effort notice to every active user of a vendor. */
export async function notifyVendorMembers(
  db: any,
  notify: (args: { recipientId: string; templateKey: string; data: Record<string, unknown> }) => Promise<unknown>,
  vendorId: string,
  templateKey: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    const members: { id: string }[] = await db.user.findMany({ where: { vendorId, isActive: true }, select: { id: true } });
    const results = await Promise.allSettled(members.map((m) => notify({ recipientId: m.id, templateKey, data })));
    for (const r of results) if (r.status === "rejected") console.error("Vendor notification failed", r.reason);
  } catch (err) {
    console.error("Vendor notification failed", err);
  }
}
