import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "./auth";

/** Dashboard drill-downs list company-wide records: never for vendor or customer accounts,
 *  whatever permissions their role carries. Use after authenticate + requirePermission. */
export function denyExternalAccounts(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.auth || req.auth.vendorId || req.auth.customerId) return res.status(403).json({ error: "Forbidden" });
  next();
}
