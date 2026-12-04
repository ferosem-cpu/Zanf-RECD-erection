/** The one way a site status update is written, shared by the typed form (POST /sites/:id/stage-events) and the
 *  voice form (POST /sites/:id/voice-status): the event, the site's current stage, then the customer notices. */
import { STAGE_KEY, statusDisplayLabel } from "@recd/shared";
import { closeSiteIfPaidSafe } from "./paidSiteClose";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { recordStageEvent } from "./siteStage";
import { notifyPortalCustomers } from "./portalNotify";
import { send as sendNotification } from "./notifications/notificationService";

export const findSiteForStageEvent = (id: string) =>
  prisma.site.findUnique({
    where: { id },
    include: { order: { include: { product: true, lineItems: { include: { product: true } } } } },
  });
export type SiteForStageEvent = NonNullable<Awaited<ReturnType<typeof findSiteForStageEvent>>>;

export interface StageEventInput {
  stageDefinitionId: string;
  statusOptionId: string;
  comment: string;
  photoUrl?: string;
  reopen?: boolean;
  postponedTo?: string;
}
export type VoiceNoteInput = Omit<Prisma.SiteStageEventVoiceCreateWithoutStageEventInput, "id" | "createdAt">;

export async function createStageEvent(siteId: string, data: StageEventInput, userId: string, voice?: VoiceNoteInput) {
  const result = await recordStageEvent(prisma, {
    siteId,
    stageDefinitionId: data.stageDefinitionId,
    statusOptionId: data.statusOptionId,
    comment: data.comment,
    photoUrl: data.photoUrl,
    userId,
    reopen: data.reopen,
    postponedTo: data.postponedTo,
    voice,
  });
  if (!result.ok) {
    throw Object.assign(new Error(result.error), { status: result.status, code: result.code });
  }
  if (result.event.statusOption.key === "done") await closeSiteIfPaidSafe(prisma, siteId, userId);
  return result.event;
}
export type CreatedStageEvent = Awaited<ReturnType<typeof createStageEvent>>;

export async function notifyStageEvent(site: SiteForStageEvent, event: CreatedStageEvent): Promise<void> {
  const customerContact = await prisma.user.findFirst({ where: { customerId: site.order.customerId } });
  if (customerContact) {
    const recdUnits = [
      `${site.order.product.name} (${site.order.product.model})${site.order.quantity > 1 ? ` x${site.order.quantity}` : ""}`,
      ...site.order.lineItems.map(
        (li) => `${li.product.name} (${li.product.model})${li.quantity > 1 ? ` x${li.quantity}` : ""}`,
      ),
    ];
    await sendNotification({
      recipientId: customerContact.id,
      templateKey: "site_stage_updated",
      data: {
        stage: event.stageDefinition.label,
        status: statusDisplayLabel(event.statusOption.label, event.postponedTo),
        comment: event.comment,
        orderNumber: site.order.orderNumber,
        address: site.address,
        companyName: site.companyName,
        recdUnits,
      },
    });
  }

  // Customer Portal: tell the customer's portal users when a site is commissioned (best effort).
  if (event.stageDefinition.key === STAGE_KEY.COMMISSIONED) {
    void notifyPortalCustomers(site.order.customerId, {
      templateKey: "portal_site_commissioned",
      subject: "Site commissioned: " + (site.companyName ?? site.order.orderNumber),
      lines: ["Good news: your site " + (site.companyName ?? site.order.orderNumber) + " (order " + site.order.orderNumber + ") has been commissioned."],
      path: "/sites/" + site.id,
    }).catch(() => undefined);
  }
}
