/** Production wiring for the vendor WhatsApp sign-in routes. */
import { prisma } from "../lib/prisma";
import { authLimiter } from "../routes/auth";
import { createVendorWaLoginRouter } from "../routes/vendorWaLogin";
import { normalisePhone } from "./portalDomain";
import { queueVendorWaOtp, vendorWaPolicy } from "./whatsappBridgeProd";

export const vendorWaLoginRouter = createVendorWaLoginRouter({
  db: prisma, limiter: authLimiter, normalise: normalisePhone, policy: vendorWaPolicy, queue: queueVendorWaOtp,
});
