/** Production wiring for the vendor portal routers (tests build them with fakes). */
import { prisma } from "../lib/prisma";
import { authenticate } from "../middleware/auth";
import { send } from "./notifications/notificationService";
import { createVendorUsersRouter } from "../routes/vendorUsers";
import { createVendorPortalRouter } from "../routes/vendorPortal";
import { createRfqRouter } from "../routes/rfqs";
import { deleteFiles, getFile, putFile } from "../lib/portalStorage";

export const vendorPortalUrl = () => (process.env.VENDOR_PORTAL_URL || "https://vendor.zanf.org").replace(/\/+$/, "");

export const vendorStorage = { put: putFile, get: getFile, remove: deleteFiles };

export const rfqRouter = createRfqRouter({
  authenticate, db: prisma, notify: send, storage: vendorStorage,
  jobWhatsapp: async (workOrderId) => (await import("./whatsappBridgeProd")).queueVendorJobNotice(workOrderId),
});

export const vendorUsersRouter = createVendorUsersRouter({ authenticate, db: prisma, notify: send, portalUrl: vendorPortalUrl });

export const vendorPortalRouter = createVendorPortalRouter({ authenticate, db: prisma, notify: send, storage: vendorStorage });
