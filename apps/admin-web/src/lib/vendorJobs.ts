// Pure helpers for giving work orders to vendors. Dates are India calendar dates.

/** "2026-12-20" -> the end of that day in India, as ISO. */
export function dueDateToIso(date: string): string | null {
  return date ? new Date(`${date}T23:59:00+05:30`).toISOString() : null;
}

/** ISO -> "2026-12-20" in India, for a date input. */
export function isoToDateInput(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) : "";
}

export function formatDueDate(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }) : "";
}

/** With a vendor chosen only that vendor's people can be named; without one, anybody listed. */
export function assigneesFor<T extends { vendorId?: string | null }>(assignees: T[], vendorId: string): T[] {
  return vendorId ? assignees.filter((a) => a.vendorId === vendorId) : assignees;
}
