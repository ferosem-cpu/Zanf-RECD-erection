/**
 * The "new job" notices a vendor gets when a job becomes visible to it: an e-mail / in-app notice to every
 * active member, and the WhatsApp job notice (skipped for drafts and while vendor WhatsApp is off). Best effort:
 * a failed notice never undoes the job.
 */
import { prisma } from "../lib/prisma";
import { send as sendNotification } from "./notifications/notificationService";
import { notifyVendorMembers } from "./vendorJobs";

export const jobNotice = (w: { workOrderNumber: string; title: string }) => ({ workOrderNumber: w.workOrderNumber, title: w.title });

export async function noticeAssigned(vendorId: string, w: { id: string; workOrderNumber: string; title: string; dueDate?: Date | null; site?: any }) {
  await notifyVendorMembers(prisma, sendNotification, vendorId, "vendor_job_assigned", {
    ...jobNotice(w),
    siteName: w.site?.companyName || w.site?.address || "",
    dueDate: w.dueDate ? new Date(w.dueDate).toISOString() : null,
  });
  await whatsappJobNotice(w.id);
}

/** WhatsApp "new job" to the vendor's engineers (skipped for drafts and when vendor WhatsApp is switched off). Best effort. */
export async function whatsappJobNotice(workOrderId: string): Promise<void> {
  try {
    const { queueVendorJobNotice } = await import("./whatsappBridgeProd");
    await queueVendorJobNotice(workOrderId);
  } catch (err) { console.error("[vendor-wa] job notice failed", err instanceof Error ? err.name : "error"); }
}
