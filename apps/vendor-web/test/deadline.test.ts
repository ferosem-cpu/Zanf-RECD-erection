import { test } from "node:test";
import assert from "node:assert/strict";
import { countdown, isPastDue, stateLabel } from "../src/lib/rfq";
import { formatDateTime } from "../src/lib/format";

const dueAt = "2026-12-10T12:30:00.000Z";
const at = (iso: string) => Date.parse(iso);

test("the form locks at the deadline instant", () => {
  assert.equal(isPastDue(dueAt, at("2026-12-10T12:29:59.999Z")), false);
  assert.equal(isPastDue(dueAt, at(dueAt)), true);
});

test("countdown text", () => {
  assert.equal(countdown(dueAt, at("2026-12-08T09:00:00Z")), "2 days 3 hours left");
  assert.equal(countdown(dueAt, at("2026-12-10T11:00:00Z")), "1 hour 30 minutes left");
  assert.equal(countdown(dueAt, at("2026-12-10T12:29:30Z")), "Less than a minute left");
  assert.equal(countdown(dueAt, at("2026-12-11T00:00:00Z")), "Closed");
});

test("deadlines are shown in India time", () => {
  assert.match(formatDateTime(dueAt), /10 Dec 2026.*6:00.*IST/);
});

test("state labels", () => {
  const base = { open: true, status: "sent", declined: false, result: null, mine: null };
  assert.equal(stateLabel(base).text, "Awaiting your quote");
  assert.equal(stateLabel({ ...base, mine: { quoteStatus: "submitted" } }).text, "Quote sent");
  assert.equal(stateLabel({ ...base, declined: true }).text, "You declined");
  assert.equal(stateLabel({ ...base, open: false, status: "awarded", result: "not_awarded" }).text, "Not awarded");
  assert.equal(stateLabel({ ...base, open: false, status: "awarded", result: "awarded" }).text, "Awarded to you");
});
