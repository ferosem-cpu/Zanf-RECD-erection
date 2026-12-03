import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Fakes and tsc never touch SQL: this catches a column name that differs between schema.prisma and a migration.
const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const schema = read("prisma/schema.prisma");
const migration = (name: string) => read(`prisma/migrations/${name}/migration.sql`);
const SCALARS = /^(String|Int|BigInt|Float|Decimal|Boolean|DateTime|Json|Bytes)$/;

/** Column names of a model: its scalar (not relation, not list) fields. */
export function columns(model: string): string[] {
  const block = new RegExp("^model " + model + " \\{\\n([\\s\\S]*?)\\n\\}", "m").exec(schema);
  assert.ok(block, "model " + model);
  return block[1]
    .split("\n")
    .map((l) => /^\s+([a-zA-Z]\w*)\s+([A-Za-z]+)(\??)(?:\s|$)/.exec(l))
    .filter((m): m is RegExpExecArray => !!m && SCALARS.test(m[2]))
    .map((m) => m[1]);
}

/** model -> migration that creates it, with all its columns. */
export const NEW_TABLES: Record<string, string> = {
  WorkOrderEvent: "20261204100000_vendor_jobs",
  Rfq: "20261205100000_vendor_rfqs",
  RfqSite: "20261205100000_vendor_rfqs",
  RfqInvite: "20261205100000_vendor_rfqs",
  RfqQuote: "20261205100000_vendor_rfqs",
  RfqQuoteRevision: "20261205100000_vendor_rfqs",
  VendorFile: "20261206100000_vendor_files",
};
/** [model, new column, migration that adds it] */
const NEW_COLUMNS: [string, string, string][] = [
  ...["vendorId", "dueDate", "vendorNotes", "rfqId"].map((c): [string, string, string] => ["WorkOrder", c, "20261204100000_vendor_jobs"]),
  ["OtpCode", "failedAttempts", "20261204100000_vendor_jobs"],
];

for (const [model, name] of Object.entries(NEW_TABLES)) {
  test(`${name} creates every column of ${model}`, () => {
    const body = new RegExp(`CREATE TABLE IF NOT EXISTS "${model}" \\(\\n([\\s\\S]*?)\\n\\);`).exec(migration(name));
    assert.ok(body, "no CREATE TABLE for " + model);
    const created = [...body[1].matchAll(/^\s+"(\w+)"/gm)].map((m) => m[1]).sort();
    assert.deepEqual(created, columns(model).sort());
  });
}

test("added columns exist in both the schema and the migration", () => {
  for (const [model, column, name] of NEW_COLUMNS) {
    assert.ok(columns(model).includes(column), `${model}.${column} missing from schema`);
    assert.match(migration(name), new RegExp(`ALTER TABLE "${model}" ADD COLUMN IF NOT EXISTS "${column}" `), column);
  }
});
