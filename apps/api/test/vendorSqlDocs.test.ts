import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The hand-apply script must stay byte-for-byte in step with the migrations it applies and records.
const lf = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const doc = (name: string) => lf("../../docs/sql/2026-12-03-vendor-portal-" + name + ".sql");
const NAMES = ["20261204100000_vendor_jobs", "20261205100000_vendor_rfqs", "20261206100000_vendor_files"];

test("the apply script holds every migration verbatim, in order, with its SHA-256, in one transaction", () => {
  const apply = doc("apply");
  let at = 0;
  for (const name of NAMES) {
    const body = lf(`prisma/migrations/${name}/migration.sql`);
    const i = apply.indexOf(body);
    assert.ok(i > at, name + " missing or out of order");
    at = i;
    const sha = createHash("sha256").update(body).digest("hex");
    assert.ok(apply.includes(`'${sha}', now(), '${name}'`), name + " checksum");
    assert.ok(apply.includes(`WHERE NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '${name}');`));
    assert.ok(doc("readback").includes(sha), name + " checksum in read-back");
  }
  assert.equal(apply.match(/^BEGIN;$/gm)?.length, 1);
  assert.equal(apply.match(/^COMMIT;$/gm)?.length, 1);
});

test("the read-back file only reads", () => {
  assert.doesNotMatch(doc("readback").replace(/--.*$/gm, ""), /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|GRANT|REVOKE|TRUNCATE)\b/);
});

test("test accounts: only the two TEST vendors, no password, and re-runs insert nothing", () => {
  const sql = doc("test-accounts");
  assert.deepEqual([...new Set(sql.match(/[\w.+]+@[\w.]+/g))].sort(), ["ferosem+zanvendor1@gmail.com", "ferosem+zanvendor2@gmail.com"]);
  assert.equal(sql.match(/INSERT INTO/g)?.length, sql.match(/NOT EXISTS/g)?.length);
  assert.equal(sql.match(/NULL, true, false, 'TEST account'/g)?.length, 2, "no password, active, no forced change");
});

test("the remove script is scoped to the TEST vendors and never deletes finance rows", () => {
  const sql = doc("test-accounts-remove").replace(/--.*$/gm, "");
  for (const m of sql.matchAll(/(?:DELETE FROM|UPDATE) "(\w+)"[^;]*;/g)) {
    assert.match(m[0], /WHERE .*ANY \((vids|uids|rids|jids)\)/s, "unscoped: " + m[0]);
    assert.ok(!["Supplier", "Bill", "PaymentMade", "Site"].includes(m[1]) || m[0].startsWith('UPDATE "Site" SET "vendorId" = NULL'), m[0]);
  }
  assert.match(sql, /RAISE EXCEPTION 'A TEST vendor has a linked Supplier/);
});
