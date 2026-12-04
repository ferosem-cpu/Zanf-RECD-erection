import { test } from "node:test";
import assert from "node:assert/strict";
import { statusDisplayLabel, tomorrowInIndia, todayInIndia } from "@recd/shared";
import { recordStageEvent, resolvePostponedTo } from "../src/services/siteStage";

// 2026-12-04 23:30 IST = 18:00 UTC: still the 4th in India.
const NOW = new Date("2026-12-04T18:00:00Z");

test("India dates: today and tomorrow follow IST, not UTC", () => {
  assert.equal(todayInIndia(NOW), "2026-12-04");
  assert.equal(tomorrowInIndia(NOW), "2026-12-05");
  // 2026-12-04 19:00 UTC = 5 Dec 00:30 IST.
  assert.equal(todayInIndia(new Date("2026-12-04T19:00:00Z")), "2026-12-05");
});

test("Postpone to: chosen date kept, omitted = tomorrow, past refused, other statuses carry no date", () => {
  assert.deepEqual(resolvePostponedTo("postpone_to_tomorrow", "2026-12-10", NOW), { ok: true, date: "2026-12-10" });
  assert.deepEqual(resolvePostponedTo("postpone_to_tomorrow", "2026-12-04", NOW), { ok: true, date: "2026-12-04" });
  assert.deepEqual(resolvePostponedTo("postpone_to_tomorrow", undefined, NOW), { ok: true, date: "2026-12-05" });
  const past = resolvePostponedTo("postpone_to_tomorrow", "2026-12-03", NOW);
  assert.equal(past.ok, false);
  assert.equal(resolvePostponedTo("postpone_to_tomorrow", "12/10/2026", NOW).ok, false);
  assert.deepEqual(resolvePostponedTo("pending", "2026-12-10", NOW), { ok: true, date: null });
});

test("status label shows the postpone date", () => {
  assert.equal(statusDisplayLabel("Postpone to", "2026-12-10"), "Postpone to 10 Dec 2026");
  assert.equal(statusDisplayLabel("Postpone to", "2026-12-10T00:00:00.000Z"), "Postpone to 10 Dec 2026");
  assert.equal(statusDisplayLabel("Completed", null), "Completed");
});

function fakeDb(stage: { id: string; active: boolean }, currentStageId = "st-current") {
  const created: any[] = [];
  const tx: any = {
    $queryRaw: async () => [],
    site: {
      findUnique: async () => ({ id: "s1", archivedAt: null, currentStageId, currentStage: { sequenceOrder: 6 } }),
      update: async () => ({}),
    },
    stageDefinition: { findUnique: async () => ({ ...stage, label: "Structure completed", sequenceOrder: 7 }) },
    statusOption: { findUnique: async (a: any) => ({ id: a.where.id, key: a.where.id }) },
    siteStageEvent: {
      findFirst: async () => null,
      create: async (a: any) => { created.push(a.data); return { id: "ev1", ...a.data }; },
    },
  };
  return { db: { $transaction: async (fn: any) => fn(tx) } as any, created };
}

test("recordStageEvent stores the postpone date", async () => {
  const f = fakeDb({ id: "st-x", active: true });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st-x", statusOptionId: "postpone_to_tomorrow", comment: "rain", userId: "u", postponedTo: "2099-01-15" });
  assert.equal(r.ok, true);
  assert.equal(f.created[0].postponedTo.toISOString().slice(0, 10), "2099-01-15");
});

test("retired stage: refused for new updates, allowed as a note on a site still sitting at it", async () => {
  const refused = fakeDb({ id: "st-retired", active: false });
  const r1: any = await recordStageEvent(refused.db, { siteId: "s1", stageDefinitionId: "st-retired", statusOptionId: "pending", comment: "x", userId: "u" });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "stage_retired");
  assert.equal(refused.created.length, 0);

  const atIt = fakeDb({ id: "st-retired", active: false }, "st-retired");
  const r2: any = await recordStageEvent(atIt.db, { siteId: "s1", stageDefinitionId: "st-retired", statusOptionId: "pending", comment: "x", userId: "u" });
  assert.equal(r2.ok, true);
});
