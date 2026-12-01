import { test } from "node:test";
import assert from "node:assert/strict";
import { latestStatusIdForStage, latestStatusKeyForStage, reopenReason } from "../src/lib/siteStageForm";

const ev = (stage: string, statusId: string, key: string, at: string) => ({
  createdAt: at, stageDefinition: { id: stage }, statusOption: { id: statusId, key },
});
const events = [
  ev("commissioned", "s-pending", "pending", "2026-11-28T10:00:00Z"),
  ev("commissioned", "s-done", "done", "2026-11-30T10:00:00Z"),
  ev("installing", "s-done", "done", "2026-11-20T10:00:00Z"),
];

test("status defaults to the stage's own latest status, never a blanket Pending", () => {
  assert.equal(latestStatusIdForStage(events, "commissioned"), "s-done");
  assert.equal(latestStatusKeyForStage(events, "commissioned"), "done");
  assert.equal(latestStatusIdForStage(events, "dispatched"), "");
  assert.equal(latestStatusKeyForStage(events, "dispatched"), null);
});

test("reopen is required only when a Done stage would get a non-Done status", () => {
  assert.equal(reopenReason({ latestKeyForStage: "done", newStatusKey: "pending", stageSeq: 11, currentSeq: 11 }), "reopens_done");
  assert.equal(reopenReason({ latestKeyForStage: "done", newStatusKey: "done", stageSeq: 11, currentSeq: 11 }), null);
  assert.equal(reopenReason({ latestKeyForStage: null, newStatusKey: "pending", stageSeq: 1, currentSeq: 11 }), "moves_back");
  assert.equal(reopenReason({ latestKeyForStage: "pending", newStatusKey: "done", stageSeq: 11, currentSeq: 10 }), null);
});
