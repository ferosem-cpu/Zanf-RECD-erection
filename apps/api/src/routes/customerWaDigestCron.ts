/** Daily Vercel Cron for the customer WhatsApp site summary (services/customerWaDigest.ts). Same protection as
 *  agentCron.ts: `Authorization: Bearer $CRON_SECRET`, and closed when CRON_SECRET is unset. The summary itself stays off
 *  until CUSTOMER_WA_DIGEST_ENABLED / CUSTOMER_WA_DIGEST_CUSTOMERS are set. The response carries counts only. */
import { Router } from "express";
import type { DigestRunResult } from "../services/customerWaDigest";

export function createCustomerWaDigestCronRouter(deps: { secret: () => string | undefined; run: () => Promise<DigestRunResult> }): Router {
  const router = Router();
  router.get("/cron/customer-wa-digest", async (req, res) => {
    const secret = deps.secret();
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return void res.status(401).json({ error: "Unauthorized" });
    try {
      const r = await deps.run();
      res.json({ enabled: r.enabled, testMode: r.testMode, customers: r.customers, queued: r.queued, skipped: r.skipped });
    } catch (err) {
      console.error("[customer-wa-digest] run failed", err instanceof Error ? err.name : "error");
      res.status(500).json({ error: "Digest run failed" });
    }
  });
  return router;
}
