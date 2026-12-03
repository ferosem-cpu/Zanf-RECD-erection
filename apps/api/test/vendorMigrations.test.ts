import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const MIGRATIONS = ["20261204100000_vendor_jobs"];
const read = (name: string) => fs.readFileSync(path.join(__dirname, "../prisma/migrations", name, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const code = (name: string) => read(name).replace(/--.*$/gm, "");

for (const name of MIGRATIONS) {
  test(name + " is additive and idempotent", () => {
    const sql = code(name);
    assert.doesNotMatch(sql, /\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bALTER COLUMN\b|\bRENAME\b/i);
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT);/m, "the apply script owns the transaction");
    for (const m of sql.matchAll(/CREATE TABLE(?! IF NOT EXISTS)|ADD COLUMN(?! IF NOT EXISTS)|CREATE (?:UNIQUE )?INDEX(?! IF NOT EXISTS)/g)) {
      assert.fail("not idempotent: " + m[0]);
    }
    for (const m of sql.matchAll(/ADD CONSTRAINT "([^"]+)"/g)) assert.ok(sql.includes("conname = '" + m[1] + "'"), "unguarded constraint " + m[1]);
  });

  test(name + " locks every new table away from anon and authenticated", () => {
    const sql = code(name);
    for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS "([^"]+)"/g)) {
      assert.ok(sql.includes(`ALTER TABLE "${m[1]}" ENABLE ROW LEVEL SECURITY;`), m[1] + " RLS");
      assert.ok(sql.includes(`REVOKE ALL ON TABLE "${m[1]}" FROM anon, authenticated;`), m[1] + " revoke");
    }
  });
}

test("M1 grants use_vendor_portal to erection_engineer only, keyed by key", () => {
  const sql = code("20261204100000_vendor_jobs");
  assert.deepEqual([...sql.matchAll(/r\."key" = '([a-z_]+)'/g)].map((m) => m[1]), ["erection_engineer"]);
  assert.deepEqual([...sql.matchAll(/p\."key" = '([a-z_]+)'/g)].map((m) => m[1]), ["use_vendor_portal"]);
});
