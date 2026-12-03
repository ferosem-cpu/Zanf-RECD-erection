import { isVendorAccessBlocked } from "../lib/authPolicy";

/**
 * Who may sign in with a one-time code by e-mail: active customer contacts, and active engineers of an approved
 * vendor. Internal staff (no customerId/vendorId) don't use that door. vendor.zanf.org's WhatsApp door starts
 * from the same rule and narrows it to vendors.
 */
export async function findEmailOtpEligibleUser(db: any, email: string) {
  const user = await db.user.findUnique({
    where: { email },
    include: { role: true, vendor: true },
  });
  if (!user || !user.isActive) return null;

  // Customer contacts are always eligible (this is purely an additional identifier to the
  // existing Order Number + phone flow, not a new access grant).
  if (user.customerId) return user;

  // Vendor engineers are only eligible once their vendor company is approved - same gate as
  // the existing password login (see vendors.ts's approval flow, which is what provisions
  // this login in the first place).
  if (user.vendorId) {
    return isVendorAccessBlocked(user) ? null : user;
  }

  // Internal staff (no customerId/vendorId) don't use this door.
  return null;
}
