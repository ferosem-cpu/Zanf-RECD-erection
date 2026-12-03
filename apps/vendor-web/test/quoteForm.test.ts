import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyQuote, quoteBody, totalWithGst } from "../src/lib/rfq";

test("a valid quote becomes the API body", () => {
  const r = quoteBody({ amount: "1,25,000.50", gstPercent: "18", leadTimeDays: "14", validUntil: "2026-12-31", notes: "  ok  " });
  assert.deepEqual(r, { ok: true, body: { amount: 125000.5, gstPercent: 18, leadTimeDays: 14, validUntil: "2026-12-31T18:29:00.000Z", notes: "ok" } });
  assert.equal(totalWithGst(125000.5, 18), 147500.59);
});

test("optional fields may be empty", () => {
  const r = quoteBody({ ...emptyQuote, amount: "10", gstPercent: "" });
  assert.deepEqual(r, { ok: true, body: { amount: 10, gstPercent: null, leadTimeDays: null, validUntil: null, notes: null } });
});

test("bad input is explained", () => {
  for (const bad of [{ amount: "" }, { amount: "0" }, { amount: "-1" }, { amount: "abc" }, { amount: "1.005" }, { amount: "1", gstPercent: "101" }, { amount: "1", leadTimeDays: "1.5" }]) {
    assert.equal(quoteBody({ ...emptyQuote, ...bad }).ok, false, JSON.stringify(bad));
  }
});
