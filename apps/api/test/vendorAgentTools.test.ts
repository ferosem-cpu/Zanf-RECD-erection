import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PERMISSION_KEY } from "@recd/shared";
import { zanAppFinanceTools } from "../src/agent/tools/zanAppFinanceTools";
import { zanAppWriteTools } from "../src/agent/tools/zanAppWriteTools";

// The agent refuses vendor accounts wherever the REST routes now do (slice 0), even if a super admin were to
// switch the agent on for the vendor role.
const vendor = { userId: "u1", roleKey: "erection_engineer", vendorId: "vA", customerId: null, permissions: new Set<string>(Object.values(PERMISSION_KEY)), conversationId: "c1" } as any;

test("payables, vendor-bill search and vendor-bill creation refuse a vendor account", async () => {
  const tools = [...zanAppFinanceTools, ...zanAppWriteTools] as any[];
  for (const name of ["get_payables", "search_vendor_bills", "create_vendor_invoice"]) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, name);
    const out = await tool.handler({ lineItems: [], billNumber: "X" }, vendor);
    assert.ok(out.error, name + " " + JSON.stringify(out));
  }
});
