/**
 * VENDOR_EMAIL_ALLOWLIST (plan section 8, Q8): while testing, notification e-mails to VENDOR users go only to
 * listed addresses. Comma list of exact addresses and "local+*@domain" patterns. Unset or empty = send normally.
 * Customers, staff and the sign-in code (otp_code) are never filtered.
 */
export const NEVER_FILTERED_TEMPLATES: ReadonlySet<string> = new Set(["otp_code"]);

export function parseAllowlist(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function matches(pattern: string, email: string): boolean {
  if (!pattern.includes("*")) return pattern === email;
  // "*" stands for any run of characters other than "@" (so it cannot cross into the domain).
  const regex = pattern.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^@]*");
  return new RegExp("^" + regex + "$").test(email);
}

export function emailAllowed(email: string, allowlist: string[]): boolean {
  const e = email.trim().toLowerCase();
  return allowlist.length === 0 || allowlist.some((p) => matches(p, e));
}
