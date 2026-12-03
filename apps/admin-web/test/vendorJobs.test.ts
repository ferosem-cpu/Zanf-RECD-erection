import { test } from "node:test";
import assert from "node:assert/strict";
import { assigneesFor, dueDateToIso, isoToDateInput } from "../src/lib/vendorJobs";

test("a due date means the end of that day in India, and reads back as the same date", () => {
  assert.equal(dueDateToIso("2026-12-20"), "2026-12-20T18:29:00.000Z");
  assert.equal(isoToDateInput(dueDateToIso("2026-12-20")), "2026-12-20");
  assert.equal(dueDateToIso(""), null);
});

test("a vendor job can only name that vendor's people", () => {
  const people = [{ id: "a", vendorId: "vA" }, { id: "b", vendorId: "vB" }, { id: "s", vendorId: null }];
  assert.deepEqual(assigneesFor(people, "vA").map((p) => p.id), ["a"]);
  assert.equal(assigneesFor(people, "").length, 3);
});
