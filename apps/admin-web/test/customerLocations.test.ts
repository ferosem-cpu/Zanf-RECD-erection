import { test } from "node:test";
import assert from "node:assert/strict";
import { addUserHint, normaliseMobile, accessLabel, locationName, locationOptions, assignableSites, assignHint, addLocationHint, assignReady, movingSites, unassignable, unassignHint, shortAddress, fullAddress, type LocationRow } from "../src/lib/customerLocations";

const locs: LocationRow[] = [
  { id: "b", name: "Bangalore", active: true }, { id: "m", name: "Mangalore", active: true }, { id: "y", name: "Mysore", active: false },
];

test("dropdown options: active locations, sorted, plus the current one even when deactivated", () => {
  assert.deepEqual(locationOptions(locs).map((l) => l.name), ["Bangalore", "Mangalore"]);
  assert.deepEqual(locationOptions(locs, "y").map((l) => l.name), ["Bangalore", "Mangalore", "Mysore"]);
  assert.deepEqual(locationOptions([], null), []);
});

test("labels: no location = customer admin; a deactivated location warns that its users cannot sign in", () => {
  assert.equal(accessLabel(locs, null), "Customer admin");
  assert.equal(accessLabel(locs, "b"), "Bangalore only");
  assert.match(accessLabel(locs, "y"), /cannot sign in/);
  assert.equal(accessLabel(locs, "zzz"), "Unknown location");
  assert.match(locationName(locs, null), /All locations/);
  assert.equal(locationName(locs, "y"), "Mysore (deactivated)");
});

test("mobile: +91 and 10 digits, blank allowed, junk rejected", () => {
  assert.equal(normaliseMobile("98765 43210"), "+919876543210");
  assert.equal(normaliseMobile("+91 98765-43210"), "+919876543210");
  assert.equal(normaliseMobile("09876543210"), "+919876543210");
  assert.equal(normaliseMobile("  "), "");
  for (const bad of ["12345", "5876543210", "98765432101", "abc"]) assert.equal(normaliseMobile(bad), null, bad);
});

test("add-portal-user hint: empty = ready, otherwise says what is missing", () => {
  assert.equal(addUserHint({ name: "A", email: "a@b.in", phone: "" }), "");
  assert.equal(addUserHint({ name: "A", email: "a@b.in", phone: "9876543210" }), "");
  assert.match(addUserHint({ name: " ", email: "a@b.in", phone: "" }), /name/);
  assert.match(addUserHint({ name: "A", email: "nope", phone: "" }), /e-mail/);
  assert.match(addUserHint({ name: "A", email: "a@b.in", phone: "123" }), /Mobile/);
});

test("assign-sites box: unassigned by default, all on request, search by site or order", () => {
  const s = [{ id: "1", name: "VRL", orderNumber: "ORD-6021", stage: null, customerLocationId: null }, { id: "2", name: "BPCL", orderNumber: "ORD-6007", stage: null, customerLocationId: "b" }];
  assert.deepEqual(assignableSites(s, false).map((x) => x.id), ["1"]);
  assert.deepEqual(assignableSites(s, true).map((x) => x.id), ["1", "2"]);
  assert.deepEqual(assignableSites(s, true, "6007").map((x) => x.id), ["2"]);
  assert.match(assignHint("", 2), /location/); assert.match(assignHint("b", 0), /site/); assert.equal(assignHint("b", 1), "");
});

test("assign-sites: address shown short (city first), full in tooltip; search matches address, city and product", () => {
  const full = "Plot 4, MIDC Road, Chincholi, Gulbarga - 585307, Karnataka";
  const a = { id: "1", name: "BPCL", orderNumber: "ORD-6007", stage: null, customerLocationId: null, address: full, city: null, product: "RECD-500" };
  const b = { id: "2", name: "BPCL", orderNumber: "ORD-9", stage: null, customerLocationId: null, address: "Hubli", city: "Hubballi" };
  assert.equal(shortAddress({ address: "Gulbarga", city: null }), "Gulbarga");
  assert.equal(shortAddress({ address: full + " extra extra extra", city: null }).length <= 48, true);
  assert.equal(shortAddress({ address: full, city: "Gulbarga" }), "Gulbarga");
  assert.equal(fullAddress(a), full); assert.equal(shortAddress({ address: null, city: null }), "");
  assert.deepEqual(assignableSites([a, b], false, "gul").map((x) => x.id), ["1"]);
  assert.deepEqual(assignableSites([a, b], false, "hubballi").map((x) => x.id), ["2"]);
  assert.deepEqual(assignableSites([a, b], false, "recd-500").map((x) => x.id), ["1"]);
  assert.deepEqual(assignableSites([a, b], false, "bpcl").map((x) => x.id), ["1", "2"]);
});

test("add-location hint: empty, spaces, duplicate in any case (deactivated too), too long; ready = empty string", () => {
  for (const blank of ["", "   "]) assert.equal(addLocationHint(blank, locs), "Type a location name to enable Add location.");
  assert.equal(addLocationHint(" bangalore ", locs), "Bangalore already exists for this customer.");
  assert.equal(addLocationHint("MYSORE", locs), "Mysore already exists for this customer. It is deactivated: use Reactivate.");
  assert.match(addLocationHint("x".repeat(81), locs), /80 characters/);
  assert.equal(addLocationHint("x".repeat(80), locs), "");
  assert.equal(addLocationHint("Hubli", []), "");
});

test("assign hint knows when there is no active location yet; ready line names the location and count", () => {
  assert.equal(assignHint("", 0, 0), "Add a location above first, then choose it here.");
  assert.match(assignHint("", 2, 2), /Choose a location/);
  assert.match(assignHint("b", 0, 2), /Tick at least one site/);
  assert.equal(assignHint("b", 1, 2), "");
  assert.match(assignHint("", 2), /Choose a location/);
  assert.equal(assignReady("Gulbarga", 1), "Ready: assign 1 site to Gulbarga.");
  assert.equal(assignReady("Gulbarga", 3), "Ready: assign 3 sites to Gulbarga.");
});

const site = (id: string, customerLocationId: string | null) => ({ id, name: id, orderNumber: null, stage: null, customerLocationId });
const some = [site("1", null), site("2", "b"), site("3", "m")];

test("moving sites: only picked sites that sit in a different location", () => {
  assert.deepEqual(movingSites(some, ["1", "2", "3"], "b").map((s) => s.id), ["3"]);
  assert.deepEqual(movingSites(some, ["1"], "b"), []);
  assert.deepEqual(movingSites(some, ["3"], "m"), []);
});

test("unassign: only picked sites that have a location are sent, and the hint explains a disabled button", () => {
  assert.deepEqual(unassignable(some, ["1", "2", "3", "ghost"]), ["2", "3"]);
  assert.deepEqual(unassignable(some, []), []);
  assert.equal(unassignHint(some, ["1", "2"], true), "");
  assert.equal(unassignHint(some, ["2"], false), ""); // ticked while "show all" was on, then switched off: still ticked
  assert.match(unassignHint(some, [], false), /Show sites that already have a location/);
  assert.match(unassignHint(some, ["1"], true), /Tick at least one site that has a location/);
});
