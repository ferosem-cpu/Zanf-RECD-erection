import { test } from "node:test";
import assert from "node:assert/strict";
import { canAward, compareQuotes, istInputToIso, totalWithGst } from "../src/lib/rfq";

test("totals include GST to the paisa", () => {
  assert.equal(totalWithGst("1000.00", "18"), 1180);
  assert.equal(totalWithGst("0.10", "18.00"), 0.12);
  assert.equal(totalWithGst("500", null), 500);
});

test("cheapest total first; the lowest is marked; withdrawn quotes never are", () => {
  const rows = compareQuotes([
    { id: "a", amount: "100", gstPercent: "28", status: "submitted" },
    { id: "b", amount: "110", gstPercent: "5", status: "submitted" },
    { id: "c", amount: "1", gstPercent: null, status: "withdrawn" },
  ]);
  assert.deepEqual(rows.map((r) => [r.quote.id, r.total, r.lowest]), [["b", 115.5, true], ["a", 128, false], ["c", 1, false]]);
});

test("deadline inputs are India time", () => {
  assert.equal(istInputToIso("2026-12-10T18:00"), "2026-12-10T12:30:00.000Z");
  assert.equal(istInputToIso(""), null);
});

test("award is offered only when closed or past the deadline", () => {
  const dueAt = "2026-12-10T12:30:00.000Z";
  assert.equal(canAward({ status: "sent", dueAt }, Date.parse(dueAt) - 1), false);
  assert.equal(canAward({ status: "sent", dueAt }, Date.parse(dueAt)), true);
  assert.equal(canAward({ status: "closed", dueAt }, 0), true);
  assert.equal(canAward({ status: "awarded", dueAt }, Date.parse(dueAt) + 1), false);
});
