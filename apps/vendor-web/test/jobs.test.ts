import { test } from "node:test";
import assert from "node:assert/strict";
import { isOverdue, mapsUrl, nextMove } from "../src/lib/jobs";

test("vendor moves: assigned -> in progress -> completed, nothing else", () => {
  assert.equal(nextMove("assigned")?.to, "in_progress");
  assert.equal(nextMove("in_progress")?.to, "completed");
  for (const status of ["completed", "cancelled", "draft"]) assert.equal(nextMove(status), null, status);
});

test("overdue only while the job is open", () => {
  const dueDate = "2026-12-01T18:29:00.000Z";
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.equal(isOverdue({ dueDate, status: "assigned" }, now), true);
  assert.equal(isOverdue({ dueDate, status: "completed" }, now), false);
  assert.equal(isOverdue({ dueDate: null, status: "assigned" }, now), false);
});

test("maps link prefers GPS, falls back to the address, and encodes it", () => {
  assert.match(mapsUrl({ gps: { lat: 12.5, lng: 77.5 }, address: "x", companyName: null })!, /query=12\.5%2C77\.5$/);
  assert.match(mapsUrl({ gps: null, address: "1 Road & Lane", companyName: "TEST Co" })!, /query=TEST%20Co%2C%201%20Road%20%26%20Lane$/);
  assert.equal(mapsUrl({ gps: null, address: null, companyName: null }), null);
});
