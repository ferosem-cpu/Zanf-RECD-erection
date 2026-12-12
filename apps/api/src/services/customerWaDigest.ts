/** Daily WhatsApp summary of site status changes for a customer's portal users (WhatsappOutbox, group "custdigest").
 *
 * One message per portal user per IST day, listing only the site stages whose status CHANGED in the window (a repeat
 * "Pending" note on the same stage is not news). Stage and status labels only: update comments can hold internal
 * notes, so they are never sent. Each user sees only the sites the portal lets them see (portalScope rules: customer
 * admin = all sites, location user = that location's sites).
 *
 * Off unless all of these hold (env, read at queue time AND again at poll/claim, so turning it off stops queued rows):
 *   CUSTOMER_WA_DIGEST_ENABLED    "true"
 *   CUSTOMER_WA_DIGEST_CUSTOMERS  comma list of customer ids (empty = nobody)
 *   CUSTOMER_WA_DIGEST_TEST_USERS optional comma list of user ids. When set, test mode: each listed customer's full
 *                                 summary goes ONLY to these users, never to the customer's own portal users.
 * Sends are held to the IST window 09:00-20:00 (a row that is not sent by 20:00 expires instead of going out at night).
 *
 * Marker row: waGroup "custdigest", inboundId "digest:<customerId>:<userId>:<YYYYMMDD>", mappingId "digest:<userId>".
 * The recipient number only ever comes from the user's own row. Nothing here logs a number or a text. */
import { statusDisplayLabel } from "@recd/shared";
import type { NewOutbox, OtpUserLoader } from "./whatsappBridge";

export const DIGEST_GROUP = "custdigest";
export const DIGEST_WINDOW_MS = 24 * 60 * 60_000;
/** Hours (IST) in which a summary may be handed to the bridge. */
export const DIGEST_SEND_FROM_HOUR_IST = 9;
export const DIGEST_SEND_UNTIL_HOUR_IST = 20;
export const DIGEST_TTL_MS = 3 * 60 * 60_000;
export const DIGEST_MAX_SITES = 12;
export const DIGEST_MAX_ROWS_PER_RUN = 40;
const ID = /^[A-Za-z0-9_-]{1,60}$/;
const IST_MS = 5.5 * 3600_000;

// ---------- policy ----------

export interface DigestPolicy { enabled: boolean; customers: ReadonlySet<string>; testUsers: ReadonlySet<string> }
const idList = (raw: string | undefined) => new Set((raw ?? "").split(",").map((s) => s.trim()).filter((s) => ID.test(s)));

export function parseDigestPolicy(env: Record<string, string | undefined>): DigestPolicy {
  return {
    enabled: (env.CUSTOMER_WA_DIGEST_ENABLED ?? "").trim().toLowerCase() === "true",
    customers: idList(env.CUSTOMER_WA_DIGEST_CUSTOMERS),
    testUsers: idList(env.CUSTOMER_WA_DIGEST_TEST_USERS),
  };
}
export const digestOnFor = (p: DigestPolicy, customerId: string) => p.enabled && p.customers.has(customerId);
export const isTestMode = (p: DigestPolicy) => p.testUsers.size > 0;

// ---------- IST time helpers ----------

/** "20261211" for the IST calendar day of `t`. */
export const istDayKey = (t: Date) => new Date(t.getTime() + IST_MS).toISOString().slice(0, 10).replace(/-/g, "");
const istHour = (t: Date) => new Date(t.getTime() + IST_MS).getUTCHours();
export const inSendWindow = (t: Date) => istHour(t) >= DIGEST_SEND_FROM_HOUR_IST && istHour(t) < DIGEST_SEND_UNTIL_HOUR_IST;
/** 20:00 IST on the IST day of `t`. */
export function sendWindowEnd(t: Date): Date {
  const d = new Date(t.getTime() + IST_MS).toISOString().slice(0, 10);
  return new Date(Date.parse(d + "T" + String(DIGEST_SEND_UNTIL_HOUR_IST).padStart(2, "0") + ":00:00Z") - IST_MS);
}
const fmtDay = (t: Date) => t.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

// ---------- what changed ----------

export interface DigestEvent {
  siteId: string; stageId: string; stageLabel: string; stageSeq: number;
  statusKey: string; statusLabel: string; postponedTo: string | null; createdAt: Date;
}
export interface DigestSite { id: string; name: string; orderNumber: string; locationId: string | null }
export interface SiteChange { site: DigestSite; lines: { stageSeq: number; text: string }[] }

const sameStatus = (a: Pick<DigestEvent, "statusKey" | "postponedTo">, b: Pick<DigestEvent, "statusKey" | "postponedTo">) =>
  a.statusKey === b.statusKey && (a.postponedTo ?? null) === (b.postponedTo ?? null);

/** Per site and stage: the last status in the window, kept only when it differs from the last status before it. */
export function changesFrom(sites: DigestSite[], inWindow: DigestEvent[], priorLatest: DigestEvent[]): SiteChange[] {
  const prior = new Map(priorLatest.map((e) => [e.siteId + "|" + e.stageId, e]));
  const last = new Map<string, DigestEvent>();
  for (const e of [...inWindow].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) last.set(e.siteId + "|" + e.stageId, e);
  const bySite = new Map<string, SiteChange>();
  for (const [key, e] of last) {
    const before = prior.get(key);
    if (before && sameStatus(before, e)) continue;
    const site = sites.find((s) => s.id === e.siteId);
    if (!site) continue;
    const c = bySite.get(site.id) ?? { site, lines: [] };
    c.lines.push({ stageSeq: e.stageSeq, text: e.stageLabel + ": " + statusDisplayLabel(e.statusLabel, e.postponedTo) });
    bySite.set(site.id, c);
  }
  const out = [...bySite.values()];
  for (const c of out) c.lines.sort((a, b) => a.stageSeq - b.stageSeq);
  return out.sort((a, b) => a.site.name.localeCompare(b.site.name));
}

/** The sites a portal user may see: customer admin (no location) = all, location user = that location only. */
export const visibleTo = (changes: SiteChange[], locationId: string | null) =>
  locationId === null ? changes : changes.filter((c) => c.site.locationId === locationId);

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function buildDigestText(args: { customerName: string; day: Date; changes: SiteChange[]; portalBase: string; test?: boolean }): string {
  const shown = args.changes.slice(0, DIGEST_MAX_SITES);
  const lines = [
    (args.test ? "[TEST] " : "") + "*Zan-F: today's site updates*",
    clip(args.customerName.trim(), 80) + ", " + fmtDay(args.day),
    "",
  ];
  shown.forEach((c, i) => {
    lines.push((i + 1) + ". " + clip(c.site.name, 80) + " (" + c.site.orderNumber + ")");
    for (const l of c.lines) lines.push("   - " + l.text);
  });
  if (args.changes.length > shown.length) lines.push("", "+" + (args.changes.length - shown.length) + " more sites on the portal.");
  lines.push("", "Details: " + args.portalBase.replace(/\/+$/, "") + "/sites", "This is an automatic daily summary from Zan-F.");
  return lines.join("\n");
}

// ---------- marker rows ----------

const ROW_INBOUND = /^digest:([A-Za-z0-9_-]{1,60}):([A-Za-z0-9_-]{1,60}):(\d{8})$/;
const ROW_MAPPING = /^digest:([A-Za-z0-9_-]{1,60})$/;
export const isDigestRow = (r: { waGroup: string; inboundId: string; mappingId: string }) => {
  const a = ROW_INBOUND.exec(r.inboundId), b = ROW_MAPPING.exec(r.mappingId);
  return r.waGroup === DIGEST_GROUP && !!a && !!b && a[2] === b[1];
};
export const isDigestMarked = (r: { waGroup: string; inboundId: string; mappingId: string }) =>
  r.waGroup === DIGEST_GROUP || r.inboundId.startsWith("digest:") || r.mappingId.startsWith("digest:");
export const digestRowParts = (r: { inboundId: string }) => {
  const m = ROW_INBOUND.exec(r.inboundId);
  return m ? { customerId: m[1], userId: m[2], day: m[3] } : null;
};

type LoadedUser = NonNullable<Awaited<ReturnType<OtpUserLoader>>>;
/** An active customer portal user of this customer, with a valid number on their own row. */
export const eligiblePortalUser = (u: Awaited<ReturnType<OtpUserLoader>>, customerId: string): u is LoadedUser & { phoneE164: string } =>
  !!u && u.isActive && u.roleKey === "customer" && u.customerId === customerId && !!u.phoneE164;
/** A test recipient: listed in CUSTOMER_WA_DIGEST_TEST_USERS, active, with a valid number on their own row. */
export const eligibleTestUser = (u: Awaited<ReturnType<OtpUserLoader>>, userId: string, p: DigestPolicy): u is LoadedUser & { phoneE164: string } =>
  !!u && u.isActive && !!u.phoneE164 && p.testUsers.has(userId);

/** Poll/claim re-check: switch on for the customer, inside the send window, same day, and the recipient still qualifies
 * with the same number (test users in test mode, the customer's own portal users otherwise). */
export async function reauthorizeDigestRow(
  row: { waGroup: string; inboundId: string; mappingId: string; recipientPhone: string; recipientLid: string | null },
  deps: { policy: () => DigestPolicy; loadUser: OtpUserLoader; now: Date },
): Promise<boolean> {
  try {
    if (!isDigestRow(row) || row.recipientLid) return false;
    const parts = digestRowParts(row)!;
    const p = deps.policy();
    if (!digestOnFor(p, parts.customerId) || !inSendWindow(deps.now) || istDayKey(deps.now) !== parts.day) return false;
    const u = await deps.loadUser(parts.userId);
    const ok = isTestMode(p) ? eligibleTestUser(u, parts.userId, p) : eligiblePortalUser(u, parts.customerId);
    return ok && u!.phoneE164 === row.recipientPhone;
  } catch {
    return false;
  }
}

// ---------- the daily run ----------

export interface DigestCustomerData {
  customerName: string;
  sites: DigestSite[];
  inWindow: DigestEvent[];
  /** Latest event before the window, for each (site, stage) that has an event in the window. */
  priorLatest: DigestEvent[];
}
export interface DigestDeps {
  policy: () => DigestPolicy;
  loadCustomer: (customerId: string, from: Date, to: Date) => Promise<DigestCustomerData | null>;
  /** Active customer users of the customer: id and location. Eligibility is re-decided from loadUser. */
  portalUsers: (customerId: string) => Promise<{ id: string; locationId: string | null }[]>;
  loadUser: OtpUserLoader;
  insert: (row: NewOutbox) => Promise<void>;
  portalBase: string;
  now?: () => Date;
}
export interface DigestPreview { customerId: string; userId: string; phoneE164: string; text: string }
export interface DigestRunResult { enabled: boolean; testMode: boolean; customers: number; queued: number; skipped: number; previews?: DigestPreview[] }

/** Builds each recipient's summary. With dryRun the rows are returned as previews and nothing is queued. */
export function createDigestRunner(deps: DigestDeps) {
  return async function runDigest(opts: { dryRun?: boolean; customerIds?: string[] } = {}): Promise<DigestRunResult> {
    const now = (deps.now ?? (() => new Date()))();
    const p = deps.policy();
    const res: DigestRunResult = { enabled: p.enabled, testMode: isTestMode(p), customers: 0, queued: 0, skipped: 0, ...(opts.dryRun ? { previews: [] } : {}) };
    // A dry run may name customers that are not switched on; a real run only ever covers switched-on customers.
    const customers = opts.dryRun && opts.customerIds ? opts.customerIds.filter((c) => ID.test(c)) : p.enabled ? [...p.customers] : [];
    if (!opts.dryRun && !inSendWindow(now)) return res;
    const from = new Date(now.getTime() - DIGEST_WINDOW_MS);
    const day = istDayKey(now);
    const expiresAt = new Date(Math.min(now.getTime() + DIGEST_TTL_MS, sendWindowEnd(now).getTime()));
    let rows = 0;
    for (const customerId of customers) {
      const data = await deps.loadCustomer(customerId, from, now);
      if (!data) continue;
      res.customers++;
      const changes = changesFrom(data.sites, data.inWindow, data.priorLatest);
      if (!changes.length) continue;
      const seen = new Set<string>();
      const recipients: { id: string; changes: SiteChange[]; test: boolean }[] = isTestMode(p)
        ? [...p.testUsers].map((id) => ({ id, changes, test: true }))
        : (await deps.portalUsers(customerId)).map((u) => ({ id: u.id, changes: visibleTo(changes, u.locationId), test: false }));
      for (const r of recipients) {
        if (!ID.test(r.id) || !r.changes.length) { res.skipped++; continue; }
        const u = await deps.loadUser(r.id);
        const ok = r.test ? eligibleTestUser(u, r.id, p) : eligiblePortalUser(u, customerId);
        const phone = ok ? u?.phoneE164 : null;
        if (!phone || seen.has(phone)) { res.skipped++; continue; }
        seen.add(phone);
        const text = buildDigestText({ customerName: data.customerName, day: now, changes: r.changes, portalBase: deps.portalBase, test: r.test });
        if (opts.dryRun) { res.previews!.push({ customerId, userId: r.id, phoneE164: phone, text }); continue; }
        if (rows >= DIGEST_MAX_ROWS_PER_RUN) { res.skipped++; continue; }
        await deps.insert({
          inboundId: "digest:" + customerId + ":" + r.id + ":" + day, mappingId: "digest:" + r.id, waGroup: DIGEST_GROUP,
          recipientPhone: phone, recipientLid: null, text, expiresAt,
        });
        rows++;
        res.queued++;
      }
    }
    return res;
  };
}
