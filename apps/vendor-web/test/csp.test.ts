import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCsp, SECURITY_HEADERS } from "../src/lib/csp";

test("CSP: nonce scripts only, the API origin as the single outside connection, no framing", () => {
  const csp = buildCsp("abc", "https://zan-app-api.vercel.app/some/path", true);
  assert.match(csp, /script-src 'self' 'nonce-abc' 'strict-dynamic';/);
  assert.match(csp, /connect-src 'self' https:\/\/zan-app-api\.vercel\.app;/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /media-src 'self' blob:/);
  assert.doesNotMatch(csp, /unsafe-eval|\*/);
  assert.match(buildCsp("abc", undefined, false), /'unsafe-eval'/);
});

test("microphone and camera are allowed for this origin only", () => {
  assert.equal(SECURITY_HEADERS["permissions-policy"], "microphone=(self), camera=(self), geolocation=()");
});
