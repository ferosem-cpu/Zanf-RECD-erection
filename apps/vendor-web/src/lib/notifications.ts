/**
 * What a notification says on this site. GET /notifications returns each stored payload as it is, so only known
 * keys are shown, and only the listed fields of each. Anything else is a plain "Update" - never the payload itself.
 */
import { formatDate, formatDateTime, words } from "./format";

export interface Notification {
  id: string;
  templateKey: string;
  payload: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

export function describe(n: Pick<Notification, "templateKey" | "payload">): { text: string; href: string | null } {
  const s = (key: string) => (typeof n.payload?.[key] === "string" ? (n.payload[key] as string) : "");
  switch (n.templateKey) {
    case "vendor_invite":
      return { text: "Welcome to the vendor portal.", href: null };
    case "vendor_job_assigned":
      return { text: `New job ${s("workOrderNumber")}: ${s("title")}` + (s("dueDate") ? ` (due ${formatDate(s("dueDate"))})` : ""), href: "/jobs" };
    case "vendor_job_updated":
      return { text: `Job ${s("workOrderNumber")} changed: ${s("title")}`, href: "/jobs" };
    case "work_order_assigned":
      return { text: `Work order ${s("workOrderNumber")} assigned: ${s("title")}`, href: "/jobs" };
    case "vendor_rfq_invited":
      return { text: `Request for quote ${s("rfqNumber")}: ${s("title")}` + (s("dueAt") ? `. Quote by ${formatDateTime(s("dueAt"))}` : ""), href: "/rfqs" };
    case "vendor_rfq_changed":
      return { text: `Request for quote ${s("rfqNumber")} was ${words(s("change")).toLowerCase()}`, href: "/rfqs" };
    case "vendor_rfq_result":
      return { text: `Request for quote ${s("rfqNumber")}: ${s("result") === "awarded" ? "awarded to you" : "not awarded"}`, href: "/rfqs" };
    case "vendor_assigned_site":
      return { text: "A new site has been assigned to your company.", href: "/jobs" };
    default:
      return { text: "Update", href: null };
  }
}
