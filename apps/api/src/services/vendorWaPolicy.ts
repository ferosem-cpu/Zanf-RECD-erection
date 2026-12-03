/**
 * Who may be sent a vendor sign-in code over WhatsApp. Two env vars, read at call time:
 *   VENDOR_WHATSAPP_ENABLED   "false" = off, whatever else is set. "true" = on.
 *   VENDOR_WHATSAPP_ALLOWLIST comma list of numbers. When it has any entry, only those numbers are sent to.
 * Neither set = off. Nothing here logs the list or an entry.
 */
export interface VendorWaPolicy {
  mode: "off" | "list" | "open";
  list: ReadonlySet<string>;
}
export type NormalisePhone = (raw: string) => string | null;

export function parseVendorWaPolicy(env: Record<string, string | undefined>, normalise: NormalisePhone): VendorWaPolicy {
  const enabled = (env.VENDOR_WHATSAPP_ENABLED ?? "").trim().toLowerCase();
  const entries = (env.VENDOR_WHATSAPP_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (enabled === "false") return { mode: "off", list: new Set() };
  // Invalid entries are dropped; a list with no valid entry stays a list, so nobody is sent to.
  if (entries.length) return { mode: "list", list: new Set(entries.map(normalise).filter((p): p is string => p !== null)) };
  return { mode: enabled === "true" ? "open" : "off", list: new Set() };
}

export const vendorWaAllowed = (policy: VendorWaPolicy, phoneE164: string): boolean =>
  policy.mode === "open" || (policy.mode === "list" && policy.list.has(phoneE164));
