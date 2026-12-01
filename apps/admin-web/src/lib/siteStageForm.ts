/** Helpers for the site page's "Post a status update" form.
 *
 * The form used to preselect the first status option ("Pending"), so a follow-up note on a
 * Commissioned site reopened it. Now the status starts at the stage's own latest status (a note on
 * a Done stage stays Done), or blank when the stage has no updates yet, and the form asks for an
 * explicit "Reopen" when an update would reopen a Done stage or move the site back. The API
 * enforces the same rule (services/siteStage.ts). */

export interface FormEvent {
  createdAt: string;
  stageDefinition: { id: string };
  statusOption: { id: string; key: string };
}

/** Latest status id posted for this stage, or "" when the stage has none. */
export function latestStatusIdForStage(events: FormEvent[], stageId: string): string {
  let best: FormEvent | null = null;
  for (const e of events) {
    if (e.stageDefinition.id !== stageId) continue;
    if (!best || e.createdAt >= best.createdAt) best = e;
  }
  return best ? best.statusOption.id : "";
}

export function latestStatusKeyForStage(events: FormEvent[], stageId: string): string | null {
  let best: FormEvent | null = null;
  for (const e of events) {
    if (e.stageDefinition.id !== stageId) continue;
    if (!best || e.createdAt >= best.createdAt) best = e;
  }
  return best ? best.statusOption.key : null;
}

/** What the update would do, so the form can ask for an explicit reopen. */
export function reopenReason(args: {
  latestKeyForStage: string | null;
  newStatusKey: string | null;
  stageSeq: number | undefined;
  currentSeq: number | undefined;
}): "reopens_done" | "moves_back" | null {
  if (args.latestKeyForStage === "done" && args.newStatusKey && args.newStatusKey !== "done") return "reopens_done";
  if (args.stageSeq != null && args.currentSeq != null && args.stageSeq < args.currentSeq) return "moves_back";
  return null;
}
