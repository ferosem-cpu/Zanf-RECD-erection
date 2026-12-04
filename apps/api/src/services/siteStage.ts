/**
 * Recording a site stage update (POST /sites/:id/stage-events and the assistant's
 * create_site_status_update tool share this).
 *
 * Why (Dec 2026): commissioned sites kept "reverting" to not-done the day after. Production
 * history showed two causes, both from ordinary follow-up updates:
 *  1. The status box defaulted to "Pending", so a later note on the Commissioned stage was saved
 *     as Commissioned - Pending, which reopened a Done stage.
 *  2. Any update on an EARLIER stage moved Site.currentStageId back to that stage.
 * Rules now:
 *  - A stage whose latest update is Done only gets a non-Done status when the caller explicitly
 *    asks to reopen it (409 otherwise).
 *  - An update on an earlier stage is recorded but never moves the site backwards, unless it is
 *    an explicit reopen.
 *  - Archived sites take no stage updates (unarchive first).
 * The check and the write run in one transaction with the site row locked, so two updates
 * posted at the same moment cannot both pass the check on stale data.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { POSTPONE_STATUS_KEY, todayInIndia, tomorrowInIndia } from "@recd/shared";

export const DONE_STATUS_KEY = "done";

export interface StageEventInput {
  siteId: string;
  stageDefinitionId: string;
  statusOptionId: string;
  comment: string;
  photoUrl?: string | null;
  userId: string;
  reopen?: boolean;
  /** "Postpone to" only, YYYY-MM-DD. Omitted = tomorrow (India). Ignored for every other status. */
  postponedTo?: string | null;
  /** Spoken note, written in the same transaction as the stage event. */
  voice?: {
    language: string;
    nativeText: string;
    englishDraft: string;
    audioStoragePath: string;
    audioSha256: string;
    mimeType: string;
  };
}

export type StageDecision =
  | { ok: true; moveCurrentStage: boolean }
  | { ok: false; status: 404 | 400 | 409; error: string; code: string };

/** Pure decision, unit tested. */
export function decideStageEvent(args: {
  archived: boolean;
  targetSeq: number;
  currentSeq: number;
  latestStatusForStage: string | null;
  newStatus: string;
  reopen: boolean;
  stageLabel: string;
}): StageDecision {
  if (args.archived) {
    return { ok: false, status: 409, code: "site_archived", error: "This site is archived. Unarchive it before posting updates." };
  }
  if (args.latestStatusForStage === DONE_STATUS_KEY && args.newStatus !== DONE_STATUS_KEY && !args.reopen) {
    return {
      ok: false,
      status: 409,
      code: "stage_already_done",
      error: `"${args.stageLabel}" is already Completed. Choose status Completed to add a note, or tick "Reopen this stage" if it really is not finished.`,
    };
  }
  const moveCurrentStage = args.targetSeq >= args.currentSeq || args.reopen;
  return { ok: true, moveCurrentStage };
}

/** Pure, unit tested: the date stored with an update. Only "Postpone to" has one; it can't be in the past. */
export function resolvePostponedTo(
  statusKey: string,
  requested: string | null | undefined,
  now: Date = new Date(),
): { ok: true; date: string | null } | { ok: false; status: 400; code: string; error: string } {
  if (statusKey !== POSTPONE_STATUS_KEY) return { ok: true, date: null };
  const date = requested || tomorrowInIndia(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(date + "T00:00:00Z").getTime())) {
    return { ok: false, status: 400, code: "bad_postpone_date", error: "Choose a valid date to postpone to." };
  }
  if (date < todayInIndia(now)) {
    return { ok: false, status: 400, code: "bad_postpone_date", error: "The postpone date can't be in the past." };
  }
  return { ok: true, date };
}

type Tx = Prisma.TransactionClient;

export async function recordStageEvent(db: PrismaClient, input: StageEventInput) {
  return db.$transaction(async (tx: Tx) => {
    // Serialise concurrent updates for the same site.
    await tx.$queryRaw`SELECT id FROM "Site" WHERE id = ${input.siteId} FOR UPDATE`;
    const site = await tx.site.findUnique({
      where: { id: input.siteId },
      select: { id: true, archivedAt: true, currentStageId: true, currentStage: { select: { sequenceOrder: true } } },
    });
    if (!site) return { ok: false as const, status: 404 as const, code: "not_found", error: "Site not found" };

    const [stage, statusOption, latest] = await Promise.all([
      tx.stageDefinition.findUnique({ where: { id: input.stageDefinitionId }, select: { id: true, label: true, sequenceOrder: true, active: true } }),
      tx.statusOption.findUnique({ where: { id: input.statusOptionId }, select: { id: true, key: true } }),
      tx.siteStageEvent.findFirst({
        where: { siteId: input.siteId, stageDefinitionId: input.stageDefinitionId },
        orderBy: { createdAt: "desc" },
        select: { statusOption: { select: { key: true } } },
      }),
    ]);
    if (!stage) return { ok: false as const, status: 400 as const, code: "bad_stage", error: "Unknown stage" };
    if (!statusOption) return { ok: false as const, status: 400 as const, code: "bad_status", error: "Unknown status" };
    // Retired stages take no new updates, except a note on a site that is still sitting at one.
    if (stage.active === false && stage.id !== site.currentStageId) {
      return { ok: false as const, status: 400 as const, code: "stage_retired", error: `"${stage.label}" is no longer used. Choose another stage.` };
    }
    const postpone = resolvePostponedTo(statusOption.key, input.postponedTo);
    if (!postpone.ok) return postpone;

    const decision = decideStageEvent({
      archived: site.archivedAt != null,
      targetSeq: stage.sequenceOrder,
      currentSeq: site.currentStage.sequenceOrder,
      latestStatusForStage: latest?.statusOption.key ?? null,
      newStatus: statusOption.key,
      reopen: input.reopen === true,
      stageLabel: stage.label,
    });
    if (!decision.ok) return decision;

    const event = await tx.siteStageEvent.create({
      data: {
        siteId: site.id,
        stageDefinitionId: stage.id,
        statusOptionId: statusOption.id,
        comment: input.comment,
        photoUrl: input.photoUrl ?? undefined,
        postponedTo: postpone.date ? new Date(postpone.date + "T00:00:00Z") : null,
        createdById: input.userId,
      },
      include: { stageDefinition: true, statusOption: true },
    });
    if (input.voice) {
      await tx.siteStageEventVoice.create({ data: { stageEventId: event.id, ...input.voice } });
    }
    // Always touch the site so "Last update" reflects the note, but only move the stage forward
    // (or back on an explicit reopen).
    await tx.site.update({
      where: { id: site.id },
      data: decision.moveCurrentStage ? { currentStageId: stage.id } : { updatedAt: new Date() },
    });
    return { ok: true as const, event };
  });
}
