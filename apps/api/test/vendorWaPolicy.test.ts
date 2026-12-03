import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVendorWaPolicy, vendorWaAllowed } from "../src/services/vendorWaPolicy";
import { normalisePhone } from "../src/services/portalDomain";
import { fakeNormalise } from "./_fakeWaPhone";

const A = "+910000000001";
const B = "+910000000002";
const allowed = (enabled: string | undefined, list: string | undefined) => {
  const p = parseVendorWaPolicy({ VENDOR_WHATSAPP_ENABLED: enabled, VENDOR_WHATSAPP_ALLOWLIST: list }, fakeNormalise);
  return [p.mode, vendorWaAllowed(p, A), vendorWaAllowed(p, B)];
};

test("switch and allow-list truth table", () => {
  for (const enabled of ["false", "FALSE", " False "]) {
    assert.deepEqual(allowed(enabled, undefined), ["off", false, false]);
    assert.deepEqual(allowed(enabled, A), ["off", false, false], "kill switch beats the list");
  }
  for (const enabled of [undefined, "", "yes", "1"]) {
    for (const list of [undefined, "", "  ", " , ,"]) assert.deepEqual(allowed(enabled, list), ["off", false, false], "safe default");
  }
  for (const enabled of [undefined, "yes", "true", "TRUE"]) assert.deepEqual(allowed(enabled, A), ["list", true, false]);
  for (const list of [undefined, "", " , "]) assert.deepEqual(allowed("true", list), ["open", true, true]);
});

test("list entries are normalised; invalid ones are dropped and a list with none valid fails closed", () => {
  assert.deepEqual(allowed(undefined, " 0000000001 , +91 00000-00002 "), ["list", true, true]);
  assert.deepEqual(allowed(undefined, "junk," + B), ["list", false, true]);
  assert.deepEqual(allowed("true", "junk"), ["list", false, false]);
});

test("the production normaliser rejects the fake numbers, so a fake can never reach a real queue", () => {
  assert.equal(normalisePhone(A), null);
  assert.equal(parseVendorWaPolicy({ VENDOR_WHATSAPP_ALLOWLIST: A }, normalisePhone).list.size, 0);
});
