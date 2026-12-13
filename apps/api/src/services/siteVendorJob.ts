/**
 * Every open site with a vendor carries a job for that vendor (Dec 2026). vendor.zanf.org lists jobs, not sites,
 * so a site given to a vendor without a job was invisible there. Used by /sites/:id/assign-vendor and by
 * scripts/backfillSiteVendorJobs.ts; both create the job exactly as POST /work-orders does for a vendor job
 * (number format, status "assigned", first status event).
 */
import { WORK_ORDER_STATUS, WORK_ORDER_TASK_TYPE } from "@recd/shared";
import { FINISHED_SITE_STAGE_KEYS } from "./vendorScope";

/** Same format as POST /work-orders. */
export function newWorkOrderNumber(now: Date = new Date(), random: () => number = Math.random): string {
  return `WO-${now.getFullYear()}-${Math.floor(10000 + random() * 90000)}`;
}

export interface SiteForJob {
  id: string;
  companyName?: string | null;
  address?: string | null;
  vendorId: string | null;
  assignedEngineerId?: string | null;
  archivedAt?: Date | null;
  currentStage?: { key: string } | null;
}

export const siteJobTitle = (site: Pick<SiteForJob, "companyName" | "address">) => {
  const name = (site.companyName || site.address || "").trim();
  return name ? `Installation of RECD - ${name}` : "Installation of RECD";
};

export const siteIsOpen = (site: Pick<SiteForJob, "archivedAt" | "currentStage">) =>
  site.archivedAt == null && !FINISHED_SITE_STAGE_KEYS.includes(site.currentStage?.key ?? "");

/** Jobs that already count as the vendor's job on the site (anything but cancelled). */
export const liveVendorJobWhere = (siteId: string, vendorId: string) => ({
  siteId,
  vendorId,
  status: { not: WORK_ORDER_STATUS.CANCELLED as string },
});

/**
 * Creates the vendor's job on an open site unless it already has one. Runs inside the caller's transaction and
 * sends nothing: the caller decides on notices. Returns the new job, or null when none was needed.
 */
export async function ensureSiteVendorJob(
  tx: any,
  args: { site: SiteForJob; vendorId: string; createdById: string; now?: Date; random?: () => number },
): Promise<{ id: string; workOrderNumber: string; title: string; dueDate: Date | null; site?: any } | null> {
  const { site, vendorId } = args;
  if (site.vendorId !== vendorId || !siteIsOpen(site)) return null;
  if (await tx.workOrder.findFirst({ where: liveVendorJobWhere(site.id, vendorId), select: { id: true } })) return null;

  // The site's engineer follows onto the job only when that person works for this vendor.
  let assignedToId: string | null = null;
  if (site.assignedEngineerId) {
    const engineer = await tx.user.findUnique({ where: { id: site.assignedEngineerId }, select: { vendorId: true } });
    if (engineer?.vendorId === vendorId) assignedToId = site.assignedEngineerId;
  }

  const status = WORK_ORDER_STATUS.ASSIGNED;
  const created = await tx.workOrder.create({
    data: {
      workOrderNumber: newWorkOrderNumber(args.now, args.random),
      siteId: site.id,
      taskType: WORK_ORDER_TASK_TYPE.INSTALLATION,
      title: siteJobTitle(site),
      assignedToId,
      vendorId,
      status,
      createdById: args.createdById,
    },
    include: { site: true },
  });
  await tx.workOrderEvent.create({ data: { workOrderId: created.id, actorUserId: args.createdById, kind: "status", toStatus: status } });
  return created;
}
