import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { LIVE_NOTIFICATION_CHANNELS, type NotificationChannel } from "@recd/shared";
import { providersByChannel } from "./providers";
import { emailAllowed, NEVER_FILTERED_TEMPLATES, parseAllowlist } from "../../lib/vendorEmailAllowlist";

export const SKIPPED_ALLOWLIST = "skipped_allowlist";

/** True when this e-mail must be held back because the recipient is a vendor user outside the test allow-list. */
async function heldByVendorAllowlist(recipientId: string, templateKey: string): Promise<boolean> {
  const allowlist = parseAllowlist(process.env.VENDOR_EMAIL_ALLOWLIST);
  if (!allowlist.length || NEVER_FILTERED_TEMPLATES.has(templateKey)) return false;
  const user = await prisma.user.findUnique({ where: { id: recipientId }, select: { email: true, vendorId: true } });
  return !!user?.vendorId && !!user.email && !emailAllowed(user.email, allowlist);
}

interface SendArgs {
  recipientId: string;
  templateKey: string;
  data: Record<string, unknown>;
  /** Defaults to the recipient's saved preference, falling back to in_app + email. */
  channels?: NotificationChannel[];
}

const DEFAULT_CHANNELS: NotificationChannel[] = ["in_app", "email"];

export async function send({ recipientId, templateKey, data, channels }: SendArgs) {
  let targetChannels = channels;
  if (!targetChannels) {
    const user = await prisma.user.findUnique({ where: { id: recipientId } });
    const saved = (user?.notificationChannels as NotificationChannel[] | null) ?? null;
    targetChannels = saved && saved.length > 0 ? saved : DEFAULT_CHANNELS;
  }

  const results = await Promise.all(
    targetChannels.map(async (channel) => {
      const provider = providersByChannel[channel];
      const skipped = channel === "email" && (await heldByVendorAllowlist(recipientId, templateKey));
      const delivered = skipped ? false : await provider.send({ recipientId, templateKey, data });
      const isLive = LIVE_NOTIFICATION_CHANNELS.includes(channel);
      return prisma.notificationLog.create({
        data: {
          recipientId,
          channel,
          templateKey,
          payload: data as Prisma.InputJsonValue,
          status: skipped ? SKIPPED_ALLOWLIST : delivered ? "sent" : isLive ? "failed" : "pending_provider_setup",
          sentAt: delivered ? new Date() : null,
        },
      });
    }),
  );
  return results;
}
