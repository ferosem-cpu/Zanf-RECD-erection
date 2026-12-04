import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { STAFF_ALERT_MAILBOX, buildStaffCustomerUpdateMail } from "../src/services/portalMail";

test("staff alerts go to the company mailbox info@zanf.in, not the app domain", () => {
  assert.equal(STAFF_ALERT_MAILBOX, process.env.STAFF_ALERT_EMAIL?.trim() || "info@zanf.in");
  assert.doesNotMatch(STAFF_ALERT_MAILBOX, /zanf\.org$/);
});

test("customer update mail names customer, site, order, change and links to Zan-APP", () => {
  const m = buildStaffCustomerUpdateMail({
    customer: "Acme Ltd", location: "Chennai", by: "Ravi", what: "Site contacts updated",
    site: "Acme Plant 2", orderNumber: "ORD-0042", adminPath: "/sites/abc", details: ["New contact list:", "- Ravi, 98400 00000", ""],
  });
  assert.equal(m.subject, "Portal update: Site contacts updated - Acme Plant 2 / ORD-0042 (Acme Ltd)");
  assert.match(m.text, /Customer: Acme Ltd - Chennai/);
  assert.match(m.text, /Changed by: Ravi/);
  assert.match(m.text, /https:\/\/app\.zanf\.org\/sites\/abc/);
  assert.doesNotMatch(m.text, /\n\n\n/);
});

test("critical changes are flagged and customer text is HTML-escaped", () => {
  const m = buildStaffCustomerUpdateMail({ customer: "A&B", by: "x", what: "Priority changed to critical", urgent: true, adminPath: "/complaints", details: ["<script>"] });
  assert.match(m.subject, /^\[CRITICAL\] /);
  assert.match(m.html, /A&amp;B/);
  assert.match(m.html, /&lt;script&gt;/);
  assert.doesNotMatch(m.html, /<script>/);
});
