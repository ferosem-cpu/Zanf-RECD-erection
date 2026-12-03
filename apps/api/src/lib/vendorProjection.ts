/**
 * Output guard for /vendor/* (modelled on lib/portalProjection.ts). Every response is built from explicit
 * allow-list mappers; this walks the final JSON as a last line of defence. Strict mode throws (fail closed);
 * otherwise the key is removed and logged. "Own vendor only" is enforced by services/vendorScope.ts - a key-name
 * check cannot tell an own record from a foreign one.
 */

/** Matched against the whole key (case-insensitive): short words that would otherwise hit "companyName" etc. */
const FORBIDDEN_EXACT = new Set(
  [
    "value", "price", "rate", "pan", "email", "phone", "contacts", "customer", "customerId", "customerName",
    "createdBy", "createdById", "recordedBy", "recordedById", "vendorId", "invites", "quotes", "awardedQuoteId",
    "awardAmount", "awardedAmount", "rejectedReason", "completionNotes", "openingBalance", "salesEngineer",
  ].map((k) => k.toLowerCase()),
);
/** Matched anywhere inside a key. */
const FORBIDDEN_PART = /gstin|password|secret|token|hash|attachmentUrl|extractionRaw|contactPhone|contactEmail|storagePath|drive/i;

export function findVendorForbiddenKeys(value: unknown, allow: ReadonlySet<string> = new Set(), path = "$", out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((v, i) => findVendorForbiddenKeys(v, allow, path + "[" + i + "]", out));
  } else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const here = path + "." + k;
      if (isForbidden(k, here, allow)) out.push(here);
      else findVendorForbiddenKeys(v, allow, here, out);
    }
  }
  return out;
}

/** `allow` holds exact JSON paths (e.g. "$.user.email" for GET /vendor/me). */
function isForbidden(key: string, path: string, allow: ReadonlySet<string>): boolean {
  if (allow.has(path)) return false;
  return FORBIDDEN_EXACT.has(key.toLowerCase()) || FORBIDDEN_PART.test(key);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  // Dates, Decimals and Buffers serialise themselves; only walk plain objects.
  if (!v || typeof v !== "object") return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function strip(value: unknown, allow: ReadonlySet<string>, path: string): unknown {
  if (Array.isArray(value)) return value.map((v, i) => strip(v, allow, path + "[" + i + "]"));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !isForbidden(k, path + "." + k, allow))
      .map(([k, v]) => [k, strip(v, allow, path + "." + k)]),
  );
}

export interface GuardOptions {
  allow?: readonly string[];
  /** Throw instead of stripping. Deliberately NOT keyed on NODE_ENV (it is "production" on build machines too). */
  strict?: boolean;
}

export function vendorSafe<T>(body: T, options: GuardOptions = {}): T {
  const allow = new Set(options.allow ?? []);
  const bad = findVendorForbiddenKeys(body, allow);
  if (!bad.length) return body;
  const message = "vendor projection: forbidden keys " + bad.slice(0, 5).join(", ");
  if (options.strict) throw new Error(message);
  console.error(message + " (removed)");
  return strip(body, allow, "$") as T;
}
