/** WhatsApp notice to a vendor's engineers when a job becomes theirs (WhatsappOutbox, group "jobnotice").
 * Same send switch as vendor sign-in codes (VENDOR_WHATSAPP_ENABLED / VENDOR_WHATSAPP_ALLOWLIST), the recipient number
 * only ever from the user's own row, and poll/claim re-check user, number, policy and that the job is still that vendor's.
 * Marker row: waGroup "jobnotice", inboundId "job:<workOrderId>:<userId>:<bucket>", mappingId "job:<userId>".
 * Contact names and phones are included on Ferose's instruction (Dec 2026), unlike the vendor portal pages. */
import type { NewOutbox, OtpUserLoader } from "./whatsappBridge";

export const JOB_NOTICE_GROUP = "jobnotice";
/** Long enough to survive a bridge restart; an older "you have a new job" message is still useful. */
export const JOB_NOTICE_TTL_MS = 12 * 60 * 60_000;
/** The same job to the same person inside one bucket is queued once (double clicks, retries). */
export const JOB_NOTICE_BUCKET_MS = 10 * 60_000;
export const JOB_NOTICE_MAX_RECIPIENTS = 20;
const ID = /^[A-Za-z0-9_-]{1,60}$/;

export const isJobNoticeRow = (r: { waGroup: string; inboundId: string; mappingId: string }) =>
  r.waGroup === JOB_NOTICE_GROUP && /^job:[A-Za-z0-9_-]{1,60}:[A-Za-z0-9_-]{1,60}:\d+$/.test(r.inboundId) && /^job:[A-Za-z0-9_-]{1,60}$/.test(r.mappingId)
  && r.inboundId.split(":")[2] === r.mappingId.slice(4);
export const isJobNoticeMarked = (r: { waGroup: string; inboundId: string; mappingId: string }) =>
  r.waGroup === JOB_NOTICE_GROUP || r.inboundId.startsWith("job:") || r.mappingId.startsWith("job:");
export const jobIdOfRow = (r: { inboundId: string }) => r.inboundId.split(":")[1];

export interface JobNoticeRecd { name: string; model: string; ratingSpec: string | null; kva: number | null; qty: number }
export interface JobNoticeData {
  workOrderId: string; vendorId: string; status: string; vendorName: string;
  workOrderNumber: string; title: string; dueDate: Date | null; scheduledDate: Date | null;
  orderNumber: string | null; siteName: string | null; address: string | null; mapUrl: string | null;
  dgKva: number | null; dgModel: string | null;
  contacts: { name: string; role: string | null; phone: string | null }[];
  recds: JobNoticeRecd[];
}

const fmtDate = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const kva = (n: number | null) => (n === null ? null : (Number.isInteger(n) ? String(n) : n.toFixed(1)) + " kVA");
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function buildJobNoticeText(d: JobNoticeData, vendorBase = "https://vendor.zanf.org"): string {
  const total = d.recds.reduce((n, r) => n + r.qty, 0);
  const lines = [
    "*Zan-F: new job assigned to " + d.vendorName + "*",
    "Job: " + d.workOrderNumber + " - " + clip(d.title, 120),
    d.orderNumber ? "Order: " + d.orderNumber : "",
    d.siteName ? "Site: " + clip(d.siteName, 120) : "",
    "Address: " + (d.address ? clip(d.address, 300) : "not recorded yet"),
    d.mapUrl ? "Map: " + d.mapUrl : "",
    "",
    "Contact person:",
    ...(d.contacts.length ? d.contacts.slice(0, 3).map((c) => "- " + [c.name, c.role ? "(" + c.role + ")" : "", c.phone ?? ""].filter(Boolean).join(" ")) : ["- not recorded yet"]),
    "",
    d.dgKva !== null || d.dgModel ? "DG set: " + [kva(d.dgKva), d.dgModel].filter(Boolean).join(", ") : "",
    "RECDs: " + (total || "not recorded"),
    ...d.recds.map((r) => "- " + r.qty + " x " + [r.name || r.model, r.ratingSpec ? "rating " + r.ratingSpec : "", kva(r.kva)].filter(Boolean).join(", ")),
    "",
    d.dueDate ? "Due by: " + fmtDate(d.dueDate) : d.scheduledDate ? "Scheduled: " + fmtDate(d.scheduledDate) : "",
    "Details: " + vendorBase.replace(/\/$/, "") + "/jobs/" + d.workOrderId,
  ];
  return lines.filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== "")).join("\n").trim();
}

/** A job a vendor can see: theirs and not a draft or cancelled. */
export const jobVisibleTo = (job: { vendorId: string | null; status: string } | null, vendorId: string | null | undefined) =>
  !!job && !!vendorId && job.vendorId === vendorId && job.status !== "draft" && job.status !== "cancelled";

/** An engineer of an approved vendor, with a number on their row that the vendor WhatsApp policy allows. */
export const eligibleVendorUser = (u: Awaited<ReturnType<OtpUserLoader>>, vendorId: string, allowed: (p: string) => boolean): u is NonNullable<typeof u> & { phoneE164: string } =>
  !!u && u.isActive && u.roleKey === "erection_engineer" && !u.customerId && u.vendorId === vendorId && u.vendorBlocked === false && !!u.phoneE164 && allowed(u.phoneE164);

export interface JobNoticeDeps {
  loadJob: (workOrderId: string) => Promise<JobNoticeData | null>;
  /** Ids of the vendor's active users; eligibility is decided here from loadUser, never from this list. */
  vendorUserIds: (vendorId: string) => Promise<string[]>;
  loadUser: OtpUserLoader;
  allowed: (phoneE164: string) => boolean;
  insert: (row: NewOutbox) => Promise<void>;
  vendorBase?: string;
  now?: () => Date;
}

export function createJobNoticeQueue(deps: JobNoticeDeps) {
  return async function queueJobNotice(workOrderId: string): Promise<{ queued: number }> {
    if (!ID.test(workOrderId)) return { queued: 0 };
    const job = await deps.loadJob(workOrderId);
    if (!job || !jobVisibleTo(job, job.vendorId)) return { queued: 0 };
    const t = (deps.now ?? (() => new Date()))();
    const bucket = Math.floor(t.getTime() / JOB_NOTICE_BUCKET_MS);
    const text = buildJobNoticeText(job, deps.vendorBase);
    const seen = new Set<string>();
    let queued = 0;
    for (const userId of (await deps.vendorUserIds(job.vendorId)).slice(0, JOB_NOTICE_MAX_RECIPIENTS)) {
      if (!ID.test(userId)) continue;
      const u = await deps.loadUser(userId);
      if (!eligibleVendorUser(u, job.vendorId, deps.allowed) || seen.has(u.phoneE164)) continue;
      seen.add(u.phoneE164);
      await deps.insert({
        inboundId: "job:" + workOrderId + ":" + userId + ":" + bucket, mappingId: "job:" + userId, waGroup: JOB_NOTICE_GROUP,
        recipientPhone: u.phoneE164, recipientLid: null, text, expiresAt: new Date(t.getTime() + JOB_NOTICE_TTL_MS),
      });
      queued++;
    }
    return { queued };
  };
}
