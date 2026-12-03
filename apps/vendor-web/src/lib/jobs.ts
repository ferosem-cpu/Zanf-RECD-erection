export interface Site {
  id: string;
  companyName: string | null;
  address: string | null;
  city: string | null;
  gps: { lat: number; lng: number } | null;
  currentStage?: string | null;
}

export interface Job {
  id: string;
  workOrderNumber: string;
  title: string;
  taskType: string;
  status: string;
  scheduledDate: string | null;
  dueDate: string | null;
  site: Site;
  canPostSiteStatus: boolean;
}

/** The one move a vendor can make from here (the API enforces the same). */
export function nextMove(status: string): { to: "in_progress" | "completed"; label: string } | null {
  if (status === "assigned") return { to: "in_progress", label: "Start job" };
  if (status === "in_progress") return { to: "completed", label: "Mark completed" };
  return null;
}

export function jobTone(status: string): "good" | "warn" | "bad" | "plain" {
  return status === "completed" ? "good" : status === "cancelled" ? "bad" : status === "in_progress" ? "warn" : "plain";
}

export function isOverdue(job: { dueDate: string | null; status: string }, now = Date.now()): boolean {
  return !!job.dueDate && (job.status === "assigned" || job.status === "in_progress") && new Date(job.dueDate).getTime() < now;
}

export function mapsUrl(site: Pick<Site, "gps" | "address" | "companyName">): string | null {
  const q = site.gps ? `${site.gps.lat},${site.gps.lng}` : [site.companyName, site.address].filter(Boolean).join(", ");
  return q ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q) : null;
}
