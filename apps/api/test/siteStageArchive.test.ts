import { test } from "node:test";
import assert from "node:assert/strict";
import { decideStageEvent, recordStageEvent } from "../src/services/siteStage";
import { isFinished, summarisePayment } from "../src/services/siteArchive";
process.env.JWT_SECRET ||= "test-secret-test-secret-test-secret-0123456789";

const base = { archived: false, targetSeq: 11, currentSeq: 11, latestStatusForStage: "done", newStatus: "pending", reopen: false, stageLabel: "Commissioned" };

test("a Pending note on a Done stage is refused (the 'reverts next day' bug)", () => {
  const d = decideStageEvent(base);
  assert.equal(d.ok, false);
  if (!d.ok) { assert.equal(d.status, 409); assert.equal(d.code, "stage_already_done"); assert.match(d.error, /already Completed/); }
});

test("a Done note on a Done stage is allowed and keeps the stage", () => {
  assert.deepEqual(decideStageEvent({ ...base, newStatus: "done" }), { ok: true, moveCurrentStage: true });
});

test("explicit reopen is allowed", () => {
  assert.deepEqual(decideStageEvent({ ...base, reopen: true }), { ok: true, moveCurrentStage: true });
});

test("every non-Done status on a Done stage needs reopen", () => {
  for (const s of ["pending", "postpone_to_tomorrow", "material_not_arrived", "awaiting_scaffolding_materials"]) {
    assert.equal(decideStageEvent({ ...base, newStatus: s }).ok, false, s);
  }
});

test("an update on an earlier stage is recorded but does not move the site back", () => {
  const d = decideStageEvent({ ...base, targetSeq: 1, latestStatusForStage: "pending", newStatus: "pending" });
  assert.deepEqual(d, { ok: true, moveCurrentStage: false });
  assert.deepEqual(decideStageEvent({ ...base, targetSeq: 1, latestStatusForStage: null, newStatus: "pending", reopen: true }), { ok: true, moveCurrentStage: true });
});

test("forward and first updates move the site as before", () => {
  assert.deepEqual(decideStageEvent({ ...base, targetSeq: 11, currentSeq: 10, latestStatusForStage: null, newStatus: "pending" }), { ok: true, moveCurrentStage: true });
  assert.deepEqual(decideStageEvent({ ...base, targetSeq: 5, currentSeq: 5, latestStatusForStage: "pending", newStatus: "postpone_to_tomorrow" }), { ok: true, moveCurrentStage: true });
});

test("archived sites take no updates", () => {
  const d = decideStageEvent({ ...base, archived: true, newStatus: "done" });
  assert.equal(d.ok, false);
  if (!d.ok) assert.equal(d.code, "site_archived");
});

/** Fake Prisma: one site at Commissioned (seq 11), Commissioned latest = Done. */
function fakeDb(opts: { latest: string | null; targetSeq: number; archived?: boolean }) {
  const created: any[] = [];
  const updates: any[] = [];
  const voices: any[] = [];
  let locked = 0;
  const tx: any = {
    $queryRaw: async () => { locked++; return []; },
    site: {
      findUnique: async () => ({ id: "s1", archivedAt: opts.archived ? new Date() : null, currentStage: { sequenceOrder: 11 } }),
      update: async (a: any) => { updates.push(a.data); return {}; },
    },
    stageDefinition: { findUnique: async () => ({ id: "st", label: "Commissioned", sequenceOrder: opts.targetSeq }) },
    statusOption: { findUnique: async (a: any) => ({ id: a.where.id, key: a.where.id }) },
    siteStageEvent: {
      findFirst: async () => (opts.latest ? { statusOption: { key: opts.latest } } : null),
      create: async (a: any) => { created.push(a.data); return { id: "ev1", ...a.data, stageDefinition: {}, statusOption: {} }; },
    },
    siteStageEventVoice: {
      create: async (a: any) => { voices.push(a.data); return a.data; },
    },
  };
  const db: any = { $transaction: async (fn: any) => fn(tx) };
  return { db, created, updates, voices, lockCount: () => locked };
}

test("recordStageEvent: refused update writes nothing", async () => {
  const f = fakeDb({ latest: "done", targetSeq: 11 });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st", statusOptionId: "pending", comment: "note", userId: "u" });
  assert.equal(r.ok, false); assert.equal(r.status, 409);
  assert.equal(f.created.length, 0); assert.equal(f.updates.length, 0);
  assert.equal(f.lockCount(), 1, "site row is locked before the check");
});

test("recordStageEvent: earlier-stage note keeps currentStage, only touches updatedAt", async () => {
  const f = fakeDb({ latest: null, targetSeq: 1 });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st", statusOptionId: "pending", comment: "note", userId: "u" });
  assert.equal(r.ok, true);
  assert.equal(f.created.length, 1);
  assert.equal("currentStageId" in f.updates[0], false);
  assert.ok(f.updates[0].updatedAt instanceof Date);
});

test("recordStageEvent: Done on Commissioned moves/keeps currentStage", async () => {
  const f = fakeDb({ latest: "pending", targetSeq: 11 });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st", statusOptionId: "done", comment: "done", userId: "u" });
  assert.equal(r.ok, true);
  assert.deepEqual(f.updates[0], { currentStageId: "st" });
});


const sampleVoice = { language: "ta", nativeText: "x", englishDraft: "y", audioStoragePath: "drive:a", audioSha256: "ab", mimeType: "audio/webm" };

test("recordStageEvent: voice note is written in the same transaction when allowed", async () => {
  const f = fakeDb({ latest: "pending", targetSeq: 11 });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st", statusOptionId: "done", comment: "done", userId: "u", voice: sampleVoice });
  assert.equal(r.ok, true);
  assert.equal(f.voices.length, 1);
  assert.equal(f.voices[0].stageEventId, "ev1");
  assert.equal(f.voices[0].language, "ta");
});

test("recordStageEvent: refused update writes no voice note", async () => {
  const f = fakeDb({ latest: "done", targetSeq: 11 });
  const r: any = await recordStageEvent(f.db, { siteId: "s1", stageDefinitionId: "st", statusOptionId: "pending", comment: "note", userId: "u", voice: sampleVoice });
  assert.equal(r.ok, false);
  assert.equal(f.created.length, 0);
  assert.equal(f.voices.length, 0);
});
test("finished = latest Commissioned or Customer sign-off update is Done", () => {
  assert.equal(isFinished([{ stageKey: "commissioned", statusKey: "done" }]), true);
  assert.equal(isFinished([{ stageKey: "customer_signoff", statusKey: "done" }]), true);
  // newest first: reopened after Done -> not finished
  assert.equal(isFinished([{ stageKey: "commissioned", statusKey: "pending" }, { stageKey: "commissioned", statusKey: "done" }]), false);
  assert.equal(isFinished([{ stageKey: "commissioning", statusKey: "done" }]), false);
  assert.equal(isFinished([]), false);
});

test("payment summary counts issued tax invoices only", () => {
  assert.deepEqual(summarisePayment([]), { taxInvoices: 0, paid: 0, unpaid: 0, state: "no_invoice" });
  assert.deepEqual(
    summarisePayment([
      { docType: "tax_invoice", status: "paid" },
      { docType: "proforma", status: "issued" },
      { docType: "tax_invoice", status: "draft" },
      { docType: "tax_invoice", status: "cancelled" },
    ]),
    { taxInvoices: 1, paid: 1, unpaid: 0, state: "paid" },
  );
  assert.equal(summarisePayment([{ docType: "tax_invoice", status: "paid" }, { docType: "tax_invoice", status: "partially_paid" }]).state, "unpaid");
});
