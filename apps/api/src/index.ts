import "dotenv/config";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import { authRouter } from "./routes/auth";
import { vendorWaLoginRouter } from "./services/vendorWaLoginProd";
import { ordersRouter } from "./routes/orders";
import { sitesRouter } from "./routes/sites";
import { complaintsRouter } from "./routes/complaints";
import { pendingActionsRouter } from "./routes/pendingActions";
import { dashboardRouter } from "./routes/dashboard";
import { usersRouter } from "./routes/users";
import { lookupsRouter } from "./routes/lookups";
import { settingsRouter } from "./routes/settings";
import { savedItemsRouter } from "./routes/savedItems";
import { customerPricingRouter } from "./routes/customerPricing";
import { customersRouter } from "./routes/customers";
import { productsRouter } from "./routes/products";
import { vendorsRouter } from "./routes/vendors";
import { rfqRouter, vendorPortalRouter, vendorUsersRouter } from "./services/vendorPortalProd";
import { quotationsRouter } from "./routes/quotations";
import { invoicesRouter } from "./routes/invoices";
import { purchaseOrdersRouter } from "./routes/purchase-orders";
import { billsRouter } from "./routes/bills";
import { customerPurchaseOrdersRouter } from "./routes/customer-purchase-orders";
import { expensesRouter } from "./routes/expenses";
import { financeDashboardRouter } from "./routes/financeDashboard";
import { ledgersRouter } from "./routes/ledgers";
import { creditNotesRouter, debitNotesRouter } from "./routes/credit-notes";
import { paymentsRouter } from "./routes/payments";
import { workOrdersRouter } from "./routes/workOrders";
import { notificationsRouter } from "./routes/notifications";
import { agentTestRouter } from "./routes/agentTest";
import { agentProvidersRouter } from "./routes/agentProviders";
import { whatsappMappingsRouter } from "./routes/whatsappMappings";
import { customerWaDigestCronRouter, whatsappBridgeRouter } from "./services/whatsappBridgeProd";
import { customerWaDigestDraftsRouter } from "./services/customerWaDigestProd";
import { agentConversationsRouter } from "./routes/agentConversations";
import { agentCronRouter } from "./routes/agentCron";
import { backupRouter } from "./routes/backup";
import { portalRouter } from "./routes/portal";
import { voiceFlowCallbackRouter, voiceRetentionCronRouter, voiceStatusRouter } from "./services/voiceStatusProd";

const app = express();

// No HTTP caching of API responses (2026-09-28 "Failed to fetch on first sign-in" fix).
// Express adds a weak ETag to every JSON response by default, so browsers revalidated every
// authenticated GET (/auth/me, /settings, lists...) with If-None-Match and got 304s - the
// production logs are full of them. That's wrong for per-user bearer-token data (a cached
// body can outlive a logout / user switch) and it is the path implicated in the intermittent
// net::ERR_FAILED / "Failed to fetch" reports. Every response is now `no-store`, with no ETag.
app.set("etag", false);
app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// Cache the CORS preflight for 10 minutes: every call from app.zanf.org is cross-origin with an
// Authorization header, so without this each request is preceded by its own OPTIONS round trip
// (double the requests, and double the exposure to a cold start or a flaky connection).
app.use(cors({ maxAge: 600 }));
// WhatsApp bridge: must see the raw body (HMAC), so it is mounted before express.json.
app.use("/wa", whatsappBridgeRouter);
// Customer Portal (signed server-to-server only): raw body for the HMAC and for file uploads, so before express.json.
app.use("/portal", portalRouter);
// Raise the body limit so base64 data-URL payloads (site photos, company logo) fit;
// the default 100kb rejects anything but a thumbnail.
app.use(express.json({ limit: "10mb" }));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/auth", authRouter);
app.use("/auth", vendorWaLoginRouter);
app.use("/orders", ordersRouter);
app.use("/customers", customersRouter);
app.use("/products", productsRouter);
// Per-route auth inside, so POST /vendors/register stays public.
app.use("/vendors", vendorUsersRouter);
app.use("/vendors", vendorsRouter);
app.use("/vendor", vendorPortalRouter);
app.use("/rfqs", rfqRouter);
app.use("/voice-flow", voiceFlowCallbackRouter);
app.use("/sites", voiceStatusRouter);
app.use("/sites", sitesRouter);
app.use("/complaints", complaintsRouter);
app.use("/pending-actions", pendingActionsRouter);
app.use("/dashboard", dashboardRouter);
app.use("/users", usersRouter);
app.use("/settings", settingsRouter);
app.use("/saved-items", savedItemsRouter);
app.use("/customer-pricing", customerPricingRouter);
app.use("/meta", lookupsRouter);
app.use("/quotations", quotationsRouter);
app.use("/invoices", invoicesRouter);
app.use("/purchase-orders", purchaseOrdersRouter);
app.use("/bills", billsRouter);
app.use("/customer-purchase-orders", customerPurchaseOrdersRouter);
app.use("/expenses", expensesRouter);
app.use("/finance", financeDashboardRouter);
app.use("/ledgers", ledgersRouter);
app.use("/credit-notes", creditNotesRouter);
app.use("/debit-notes", debitNotesRouter);
app.use("/payments", paymentsRouter);
app.use("/work-orders", workOrdersRouter);
app.use("/notifications", notificationsRouter);
// The manual agent harness can call every registered tool and is intended only for local
// verification. Never expose it from a production deployment.
if (process.env.NODE_ENV !== "production") {
  app.use("/agent", agentTestRouter);
}
app.use("/agent", agentProvidersRouter);
app.use("/whatsapp/mappings", whatsappMappingsRouter);
app.use("/whatsapp/digests", customerWaDigestDraftsRouter);
app.use("/agent", agentConversationsRouter);
app.use("/agent", agentCronRouter);
app.use("/agent", voiceRetentionCronRouter);
app.use("/agent", customerWaDigestCronRouter);
app.use("/backup", backupRouter);

// Catches anything a route handler throws or rejects with (Express 5 forwards rejected
// async handlers here automatically) so a downstream failure - like the database being
// unreachable - returns a clean error response instead of crashing the process.
const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
};
app.use(errorHandler);

const port = Number(process.env.PORT) || 4000;
if (process.env.NODE_ENV !== "production" || !process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`API listening on http://localhost:${port}`);
  });
}

export default app;
