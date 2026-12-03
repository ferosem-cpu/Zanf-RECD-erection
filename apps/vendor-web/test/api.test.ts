import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, createClient, errorMessage, TOKEN_KEY, VENDOR_ONLY_MESSAGE } from "../src/lib/api";

function setup(responses: Record<string, [number, unknown]>, token?: string) {
  const store = new Map<string, string>();
  if (token) store.set(TOKEN_KEY, token);
  const calls: { url: string; init: RequestInit }[] = [];
  let ended = 0;
  const client = createClient({
    baseUrl: "https://api.example.test",
    storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) }),
    onSessionEnd: () => { ended++; },
    fetch: (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      const [status, body] = responses[String(url).replace("https://api.example.test", "")] ?? [404, { error: "Not found" }];
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch,
  });
  return { client, calls, store, ended: () => ended };
}

test("the vendor token has its own key and travels as a bearer header", async () => {
  assert.equal(TOKEN_KEY, "zan_vendor_token");
  const t = setup({ "/vendor/jobs": [200, { jobs: [] }] }, "T1");
  assert.deepEqual(await t.client.api("/vendor/jobs"), { jobs: [] });
  assert.equal((t.calls[0].init.headers as Record<string, string>).Authorization, "Bearer T1");
  assert.equal(t.calls[0].init.credentials, undefined, "no cookies");
});

test("a 401 on a signed-in request clears the token and ends the session", async () => {
  const t = setup({ "/vendor/jobs": [401, { error: "Invalid or expired token" }] }, "T1");
  await assert.rejects(t.client.api("/vendor/jobs"), ApiError);
  assert.equal(t.store.size, 0);
  assert.equal(t.ended(), 1);
});

test("a wrong sign-in code is just an error, not a session end", async () => {
  const t = setup({ "/auth/email-otp/verify": [401, { error: "Invalid or expired OTP code" }] });
  await assert.rejects(t.client.signInWithCode("a@example.test", "000000"), /Invalid or expired/);
  assert.equal(t.ended(), 0);
});

test("only vendor accounts stay signed in", async () => {
  const bad = setup({ "/auth/email-otp/verify": [200, { token: "T2" }], "/vendor/me": [403, { error: "Forbidden" }] });
  await assert.rejects(bad.client.signInWithCode("a@example.test", "123456"), new RegExp(VENDOR_ONLY_MESSAGE));
  assert.equal(bad.store.size, 0);
  const good = setup({ "/auth/login": [200, { token: "T3" }], "/vendor/me": [200, {}] });
  await good.client.signInWithPassword("a@example.test", "pw");
  assert.equal(good.store.get(TOKEN_KEY), "T3");
});

test("files are sent raw, JSON as JSON", async () => {
  const t = setup({ "/vendor/uploads": [201, {}], "/x": [200, {}] }, "T1");
  await t.client.api("/vendor/uploads", { method: "POST", raw: new Blob(["abc"]), contentType: "image/jpeg" });
  await t.client.api("/x", { method: "PUT", body: { a: 1 } });
  assert.equal((t.calls[0].init.headers as any)["Content-Type"], "image/jpeg");
  assert.equal(t.calls[1].init.body, '{"a":1}');
});

test("validation errors read as sentences", () => {
  assert.equal(errorMessage({ error: { formErrors: [], fieldErrors: { amount: ["Required"] } } }, 400), "amount: Required");
  assert.equal(errorMessage(null, 502), "Something went wrong (502)");
});

test("a WhatsApp code is requested and verified on its own routes, and only vendor accounts stay signed in", async () => {
  const t = setup({ "/auth/wa-otp/request": [200, { ok: true }], "/auth/wa-otp/verify": [200, { token: "T4" }], "/vendor/me": [200, {}] });
  await t.client.requestWhatsappCode({ phone: "0000000001" });
  assert.equal(t.calls[0].init.body, '{"phone":"0000000001"}');
  await t.client.signInWithWhatsappCode({ email: "a@example.test" }, "123456");
  assert.equal(t.calls[1].init.body, '{"email":"a@example.test","code":"123456"}');
  assert.equal(t.store.get(TOKEN_KEY), "T4");

  const bad = setup({ "/auth/wa-otp/verify": [200, { token: "T5" }], "/vendor/me": [403, { error: "Forbidden" }] });
  await assert.rejects(bad.client.signInWithWhatsappCode({ phone: "0000000001" }, "123456"), new RegExp(VENDOR_ONLY_MESSAGE));
  assert.equal(bad.store.size, 0);
  const wrong = setup({ "/auth/wa-otp/verify": [401, { error: "Invalid or expired code" }] });
  await assert.rejects(wrong.client.signInWithWhatsappCode({ phone: "0000000001" }, "000000"), /Invalid or expired/);
  assert.equal(wrong.ended(), 0);
});
