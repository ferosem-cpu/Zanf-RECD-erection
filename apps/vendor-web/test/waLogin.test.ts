import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneLooksValid, waIdent, WA_SENT_TEXT } from "../src/lib/waLogin";

test("a mobile number is 10 digits, with or without +91, 91 or 0", () => {
  for (const ok of ["0000000001", "00000 00001", "+91 00000-00001", "910000000001", "00000000001"]) assert.equal(phoneLooksValid(ok), true, ok);
  for (const bad of ["", "000000001", "+920000000001", "100000000001", "a@example.test", "0000000001x"]) assert.equal(phoneLooksValid(bad), false, bad);
});

test("the account is named by the phone or the e-mail, never both", () => {
  assert.deepEqual(waIdent("phone", " 0000000001 ", "a@example.test"), { phone: "0000000001" });
  assert.deepEqual(waIdent("email", "0000000001", " a@example.test "), { email: "a@example.test" });
});

test("the sent message does not say whether the number exists", () => {
  assert.match(WA_SENT_TEXT, /^If that number is registered, a code is on its way on WhatsApp/);
});
