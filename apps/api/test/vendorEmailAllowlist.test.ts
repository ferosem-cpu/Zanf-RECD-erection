import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { emailAllowed, parseAllowlist } from "../src/lib/vendorEmailAllowlist";
import { providersByChannel } from "../src/services/notifications/providers";
import { send } from "../src/services/notifications/notificationService";
import { replace } from "./_fakePrisma";

const LIST = "boss@example.test, Boss+*@example.test";

test("exact addresses and local+*@domain wildcards", () => {
  const list = parseAllowlist(LIST);
  for (const ok of ["boss@example.test", "BOSS@example.test", "boss+zanvendor1@example.test"]) assert.ok(emailAllowed(ok, list), ok);
  for (const no of ["other@example.test", "boss@example.test.evil.test", "boss+x@evil.test", "xboss+1@example.test", "boss+a@b@example.test"]) {
    assert.ok(!emailAllowed(no, list), no);
  }
  assert.ok(emailAllowed("anyone@example.test", parseAllowlist("")), "empty = no filter");
  assert.ok(emailAllowed("anyone@example.test", parseAllowlist(undefined)));
});

const RECIPIENTS: Record<string, { email: string; vendorId: string | null }> = {
  vendorListed: { email: "boss+zanvendor1@example.test", vendorId: "vA" },
  vendorOther: { email: "real.vendor@example.test", vendorId: "vA" },
  customer: { email: "customer@example.test", vendorId: null },
  staff: { email: "staff@example.test", vendorId: null },
};

async function deliver(t: any, env: string | undefined, recipientId: string, templateKey: string) {
  const before = process.env.VENDOR_EMAIL_ALLOWLIST;
  if (env === undefined) delete process.env.VENDOR_EMAIL_ALLOWLIST; else process.env.VENDOR_EMAIL_ALLOWLIST = env;
  t.after(() => { if (before === undefined) delete process.env.VENDOR_EMAIL_ALLOWLIST; else process.env.VENDOR_EMAIL_ALLOWLIST = before; });
  let mailed = 0;
  replace(t, "user", { findUnique: async () => RECIPIENTS[recipientId] });
  replace(t, "notificationLog", { create: async ({ data }: any) => data });
  const original = providersByChannel.email.send;
  providersByChannel.email.send = async () => { mailed++; return true; };
  t.after(() => { providersByChannel.email.send = original; });
  const rows = await send({ recipientId, templateKey, data: {}, channels: ["in_app", "email"] });
  providersByChannel.email.send = original;
  return { mailed, statuses: rows.map((r: any) => r.status) };
}

const CASES: [string, string | undefined, string, string, boolean][] = [
  ["unlisted vendor held", LIST, "vendorOther", "vendor_invite", false],
  ["unlisted vendor held for other notices", LIST, "vendorOther", "work_order_assigned", false],
  ["listed vendor sent", LIST, "vendorListed", "vendor_invite", true],
  ["sign-in code is never held", LIST, "vendorOther", "otp_code", true],
  ["customer untouched", LIST, "customer", "site_stage_updated", true],
  ["staff untouched", LIST, "staff", "work_order_completed", true],
  ["unset sends normally", undefined, "vendorOther", "vendor_invite", true],
];

for (const [name, env, recipient, templateKey, sent] of CASES) {
  test(name, async (t) => {
    const r = await deliver(t, env, recipient, templateKey);
    assert.equal(r.mailed, sent ? 1 : 0);
    assert.deepEqual(r.statuses, ["sent", sent ? "sent" : "skipped_allowlist"]);
  });
}
