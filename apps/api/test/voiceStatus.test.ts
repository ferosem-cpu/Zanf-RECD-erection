import "./_testEnv";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PERMISSION_KEY, ROLE_KEY } from "@recd/shared";
import { ROLE_DEFINITIONS } from "../prisma/roleDefinitions";
import { createVoiceFlowCallbackRouter, createVoiceStatusRouter, type VoiceStatusDeps, type VoiceNoteRecord } from "../src/routes/voiceStatus";
import { audioType, createVoiceFlow, matchStageStatus, MAX_AUDIO_BYTES, readFlowResult, readVoiceToken, signVoiceToken, suggestFields, type FlowRequest, type VoiceJob, type VoiceJobStore } from "../src/services/voiceStatus";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const stages = [
  { id: "st-measure", key: "measuring", label: "Measuring", sequenceOrder: 4 },
  { id: "st-install", key: "installing", label: "Installing", sequenceOrder: 8 },
  { id: "st-done", key: "commissioned", label: "Commissioned", sequenceOrder: 11 },
];
const statuses = [
  { id: "so-pending", key: "pending", label: "Pending" },
  { id: "so-cladding", key: "awaiting_scaffolding_materials", label: "Cladding is pending" },
  { id: "so-done", key: "done", label: "Completed" },
];

// ---- fakes: the flow records what it was sent; reply() plays the Activepieces callback ----
let sent: FlowRequest[];
let flowUp: boolean;
let flowError: Error | null;
let jobRows: Map<string, VoiceJob>;
let files: Map<string, Buffer>;
let saved: { siteId: string; data: Record<string, unknown>; userId: string; voice: Record<string, unknown> }[];
let notes: VoiceNoteRecord[];
let driveUp: boolean;
let saveError: Error | null;
let notified: number;
beforeEach(() => {
  sent = []; flowUp = true; flowError = null; jobRows = new Map(); files = new Map(); saved = []; notes = []; driveUp = true; saveError = null; notified = 0;
});
const jobs: VoiceJobStore = {
  create: async (j) => { jobRows.set(j.id, { ...j }); },
  get: async (id) => jobRows.get(id) ?? null,
  complete: async (id, r) => { const j = jobRows.get(id); if (!j || j.status !== "pending") return false; Object.assign(j, r); return true; },
  remove: async (id) => { jobRows.delete(id); },
};
const CALLBACK_SECRET = "test-callback-secret";
const TAMIL = "குழாய் பொருத்தியாச்சு";
/** Shape of the callback body the real flow posted on 1 Dec 2026 (unused fields arrive as ""). */
const attempt = (body: unknown, errorStatus: number | "" = "") => (errorStatus === "" ? { status: 200, body, errorStatus: "" } : { status: "", body: "", errorStatus });
const flowBody = (jobId: string, english = "The pipe is fixed, cladding is pending.", native = TAMIL, code = "ta-IN") => ({
  jobId, translate1: attempt({ transcript: english, language_code: code }), transcribe1: attempt({ transcript: native, language_code: code }),
});

const sites: Record<string, unknown> = {
  s1: { id: "s1", vendorId: null, currentStageId: "st-measure" },
  sv: { id: "sv", vendorId: "v1", currentStageId: "st-measure" },
};
const fakeAuth: express.RequestHandler = (req, res, next) => {
  const role = req.header("x-role") as keyof typeof ROLE_DEFINITIONS | undefined;
  if (!role) return void res.status(401).json({ error: "Missing bearer token" });
  (req as unknown as { auth: unknown }).auth = {
    userId: req.header("x-user") ?? "u1", roleKey: role,
    customerId: role === ROLE_KEY.CUSTOMER ? "c1" : null,
    vendorId: req.header("x-vendor") ?? null,
    permissions: new Set(ROLE_DEFINITIONS[role].permissions),
  };
  next();
};
const deps: VoiceStatusDeps = {
  authenticate: fakeAuth,
  findSite: async (id) => (sites[id] as never) ?? null,
  lookups: async () => ({ stages, statuses }),
  flow: { configured: () => flowUp, send: async (r) => { if (flowError) throw flowError; sent.push(r); } },
  jobs,
  storage: {
    configured: () => driveUp,
    save: async (name, _m, bytes) => { files.set("drive:" + name, bytes); return "drive:" + name; },
    read: async (p) => files.get(p)!,
    remove: async (p) => { files.delete(p); },
  },
  createStageEvent: async (siteId, data, userId, voice) => {
    if (saveError) throw saveError;
    saved.push({ siteId, data: { ...data }, userId, voice: { ...voice } });
    return { id: "ev1", ...data } as never;
  },
  notify: async () => { notified++; },
  listVoiceNotes: async () => notes,
};

let server: Server;
let base = "";
let root = "";
before(async () => {
  // Same order as index.ts: express.json (which ignores audio bodies) and then the router.
  const full = express();
  full.use(express.json({ limit: "10mb" }));
  full.use("/voice-flow", createVoiceFlowCallbackRouter({ secret: () => CALLBACK_SECRET, jobs }));
  full.use("/sites", createVoiceStatusRouter(deps));
  await new Promise<void>((r) => { server = full.listen(0, r); });
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = root + "/sites";
});
after(() => server.close());

const AUDIO = Buffer.from("fake-webm-audio-bytes");
const role = ROLE_KEY.ERECTION_ENGINEER;
const transcribe = (site = "s1", headers: Record<string, string> = {}, q = "", body: Buffer = AUDIO) =>
  fetch(`${base}/${site}/voice-status/transcribe${q}`, { method: "POST", headers: { "x-role": role, "content-type": "audio/webm;codecs=opus", ...headers }, body: new Uint8Array(body) });
const confirm = (over: Record<string, unknown>, headers: Record<string, string> = {}, site = "s1") =>
  fetch(`${base}/${site}/voice-status`, {
    method: "POST", headers: { "x-role": role, "content-type": "application/json", ...headers },
    body: JSON.stringify({ stageDefinitionId: "st-install", statusOptionId: "so-pending", comment: "Pipe fixed, cladding pending.", audioBase64: AUDIO.toString("base64"), mimeType: "audio/webm;codecs=opus", ...over }),
  });
const reply = (body: unknown, token: string, secret = CALLBACK_SECRET) =>
  fetch(root + "/voice-flow/callback", { method: "POST", headers: { "content-type": "application/json", "x-voice-flow-secret": secret, "x-voice-callback-token": token }, body: JSON.stringify(body) });
const poll = (jobId: string, headers: Record<string, string> = {}, site = "s1") => fetch(`${base}/${site}/voice-status/jobs/${jobId}`, { headers: { "x-role": role, ...headers } });
type Draft = { voiceToken: string; english: string; nativeText: string; language: string; suggestion: Record<string, string | null>; jobId: string };
/** transcribe -> flow callback -> poll */
async function draft(english?: string, native?: string, code?: string, audio: Buffer = AUDIO): Promise<Draft> {
  const { jobId } = (await (await transcribe("s1", {}, "", audio)).json()) as { jobId: string };
  assert.equal((await reply(flowBody(jobId, english, native, code), sent.at(-1)!.callbackToken)).status, 200);
  return { ...((await (await poll(jobId)).json()) as Draft), jobId };
}

test("transcribe hands the audio to the flow and answers a job id; the poll is pending until the callback", async () => {
  const res = await transcribe();
  assert.equal(res.status, 202);
  const { jobId } = (await res.json()) as { jobId: string };
  assert.equal(sent.length, 1);
  assert.equal(sent[0].jobId, jobId);
  assert.equal(sent[0].dataUrlType, "audio/webm");
  assert.deepEqual(sent[0].audio, AUDIO);
  assert.equal((await poll(jobId)).status, 202);
  assert.equal((await reply(flowBody(jobId), sent[0].callbackToken)).status, 200);
  const j = (await (await poll(jobId)).json()) as Draft;
  assert.equal(j.language, "ta");
  assert.equal(j.nativeText, TAMIL);
  assert.equal(j.english, "The pipe is fixed, cladding is pending.");
  assert.deepEqual(j.suggestion, { stageDefinitionId: null, statusOptionId: "so-cladding" });
  assert.equal(files.size + saved.length + notified, 0);
});

test("a ?language= from an old page is ignored; iPhone audio/mp4 is relabelled for the flow", async () => {
  assert.equal((await transcribe("s1", { "content-type": "audio/mp4" }, "?language=ta")).status, 202);
  assert.equal("languageHint" in sent[0], false);
  assert.equal(sent[0].dataUrlType, "audio/m-a");
});

test("callback needs the shared secret and the job's own token, and counts once", async () => {
  const { jobId } = (await (await transcribe()).json()) as { jobId: string };
  const token = sent[0].callbackToken;
  assert.equal((await reply(flowBody(jobId), token, "wrong")).status, 401);
  assert.equal((await reply(flowBody(jobId), "not-the-token")).status, 404);
  assert.equal((await reply(flowBody("no-such-job"), token)).status, 404);
  assert.equal(jobRows.get(jobId)!.status, "pending");
  assert.equal((await reply(flowBody(jobId), token)).status, 200);
  assert.equal((await reply(flowBody(jobId, "changed"), token)).status, 409);
  assert.equal(jobRows.get(jobId)!.english, "The pipe is fixed, cladding is pending.");
  jobRows.get(jobId)!.expiresAt = new Date(Date.now() - 1);
  assert.equal((await reply(flowBody(jobId), token)).status, 404);
  assert.equal((await poll(jobId)).status, 404);
});

test("a job is visible only to the worker who recorded it, on that site", async () => {
  const d = await draft();
  assert.equal((await poll(d.jobId, { "x-user": "u2" })).status, 404);
  assert.equal((await poll(d.jobId, {}, "sv")).status, 404);
  assert.equal((await poll(d.jobId, { "x-role": ROLE_KEY.CUSTOMER })).status, 403);
  assert.equal((await fetch(`${base}/s1/voice-status/jobs/${d.jobId}`)).status, 401);
});

test("confirm saves the edited English with the recording and the server-held native transcript, then drops the job", async () => {
  const d = await draft();
  const res = await confirm({ voiceToken: d.voiceToken, comment: "Pipe fixed. Cladding pending." });
  assert.equal(res.status, 201);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].data.comment, "Pipe fixed. Cladding pending.");
  assert.equal(saved[0].userId, "u1");
  assert.equal(saved[0].voice.nativeText, TAMIL);
  assert.equal(saved[0].voice.englishDraft, "The pipe is fixed, cladding is pending.");
  assert.equal(saved[0].voice.language, "ta");
  assert.deepEqual(files.get(saved[0].voice.audioStoragePath as string), AUDIO);
  assert.equal(notified, 1);
  assert.equal(jobRows.size, 0);
});

test("confirm forwards reopen and returns a stage-rule 409 without keeping the recording", async () => {
  const d = await draft();
  const ok = await confirm({ voiceToken: d.voiceToken, reopen: true });
  assert.equal(ok.status, 201);
  assert.equal(saved[0].data.reopen, true);
  saved = []; files = new Map();
  const blocked = await draft();
  saveError = Object.assign(new Error('"Installing" is already Done. Choose status Done to add a note, or tick "Reopen this stage" if it really is not finished.'), { status: 409, code: "stage_already_done" });
  const res = await confirm({ voiceToken: blocked.voiceToken });
  assert.equal(res.status, 409);
  const body = await res.json() as { error: string; code: string };
  assert.equal(body.code, "stage_already_done");
  assert.match(body.error, /already Done/);
  assert.equal(saved.length, 0);
  assert.equal(files.size, 0);
  assert.equal(notified, 1);
});

test("re-record: only the take that is confirmed is stored; a token cannot be paired with another take", async () => {
  const first = await draft();
  const second = Buffer.from("second-take");
  const d2 = await draft("Pipe is fitted.", "पाइप लग गया", "hi-IN", second);
  assert.equal((await confirm({ voiceToken: first.voiceToken, audioBase64: second.toString("base64") })).status, 409);
  assert.equal(files.size, 0);
  assert.equal((await confirm({ voiceToken: d2.voiceToken, audioBase64: second.toString("base64") })).status, 201);
  assert.equal(files.size, 1);
});

test("confirm refuses a tampered or expired token, another user, another site, unknown stage and empty comment", async () => {
  const d = await draft();
  assert.equal((await confirm({ voiceToken: d.voiceToken.slice(0, -2) + "xx" })).status, 409);
  assert.equal((await confirm({ voiceToken: d.voiceToken }, { "x-user": "u2" })).status, 409);
  assert.equal((await confirm({ voiceToken: d.voiceToken }, { "x-vendor": "v1" }, "sv")).status, 409);
  assert.equal((await confirm({ voiceToken: d.voiceToken, stageDefinitionId: "nope" })).status, 400);
  assert.equal((await confirm({ voiceToken: d.voiceToken, comment: "   " })).status, 400);
  assert.equal(saved.length + files.size, 0);
  const claims = readVoiceToken(d.voiceToken)!;
  assert.equal(readVoiceToken(signVoiceToken({ ...claims, expiresAt: Date.now() - 1 })), null);
});

test("auth and scope: signed out, customers, roles without change_site_status, other vendor, unknown site", async () => {
  assert.equal((await fetch(`${base}/s1/voice-status/transcribe`, { method: "POST" })).status, 401);
  assert.equal((await transcribe("s1", { "x-role": ROLE_KEY.CUSTOMER })).status, 403);
  assert.equal((await transcribe("s1", { "x-role": ROLE_KEY.SALES })).status, 403);
  assert.equal((await confirm({ voiceToken: "a.b" }, { "x-role": ROLE_KEY.CUSTOMER })).status, 403);
  assert.equal((await transcribe("sv", { "x-vendor": "v2" })).status, 403);
  assert.equal((await transcribe("sv", { "x-vendor": "v1" })).status, 202);
  assert.equal((await transcribe("missing")).status, 404);
  for (const url of ["s1/voice-notes", "s1/voice-notes/n1/audio"]) {
    assert.equal((await fetch(`${base}/${url}`, { headers: { "x-role": ROLE_KEY.CUSTOMER } })).status, 403);
    assert.equal((await fetch(`${base}/${url}`)).status, 401);
  }
});

test("staff can list voice notes and play the original; storage paths and hashes are not returned", async () => {
  files.set("drive:x", AUDIO);
  notes = [{ id: "n1", stageEventId: "ev1", language: "kn", nativeText: "ಆಯಿತು", audioStoragePath: "drive:x", mimeType: "audio/webm", createdAt: new Date() }];
  const list = await (await fetch(`${base}/s1/voice-notes`, { headers: { "x-role": role } })).text();
  assert.ok(list.includes("ಆಯಿತು") && !list.includes("drive:") && !list.includes("audioStoragePath"));
  const audio = await fetch(`${base}/s1/voice-notes/n1/audio`, { headers: { "x-role": role } });
  assert.equal(audio.headers.get("content-type"), "audio/webm");
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), AUDIO);
});

test("bad audio, oversize audio, flow down, refused or failed transcription, silence", async () => {
  assert.equal((await transcribe("s1", { "content-type": "audio/amr" })).status, 415);
  assert.equal((await transcribe("s1", { "content-type": "text/plain" })).status, 415);
  assert.equal((await transcribe("s1", {}, "", Buffer.alloc(MAX_AUDIO_BYTES + 1))).status, 413);
  flowUp = false;
  assert.equal((await transcribe()).status, 503);
  flowUp = true; flowError = new Error("down");
  assert.equal((await transcribe()).status, 503);
  assert.equal(jobRows.size, 0);
  flowError = null;
  const outcome = async (body: (id: string) => unknown) => {
    const { jobId } = (await (await transcribe()).json()) as { jobId: string };
    await reply(body(jobId), sent.at(-1)!.callbackToken);
    return (await poll(jobId)).status;
  };
  assert.equal(await outcome((jobId) => ({ jobId, translate1: attempt(null, 400), transcribe1: attempt(null, 400) })), 422);
  assert.equal(await outcome((jobId) => ({ jobId, translate1: attempt(null, 429), transcribe1: attempt(null, 429), translate2: attempt(null, 403), transcribe2: attempt(null, 403) })), 503);
  assert.equal(await outcome((jobId) => flowBody(jobId, "", "")), 422);
});

test("the second Sarvam key's answer is used when the first was refused", () => {
  const r = readFlowResult({ translate1: attempt(null, 403), transcribe1: attempt(null, 429), translate2: attempt({ transcript: "Work done." }), transcribe2: attempt({ transcript: "काम पूरा", language_code: "hi-IN" }) });
  assert.deepEqual(r, { status: "done", language: "hi", nativeText: "काम पूरा", english: "Work done.", failureStatus: null });
  assert.equal(readFlowResult({ translate1: attempt({ transcript: "x" }), transcribe1: attempt(null, 500) }).status, "failed");
});

test("phrase matching is conservative; suggestions are never backwards and never commissioned/sign-off", () => {
  const m = matchStageStatus;
  // awaiting_scaffolding_materials is labelled "Cladding is pending" (Dec 2026).
  assert.deepEqual(m("The pipe has been fitted, but the cladding work is still pending."), { stageKey: null, statusKey: "awaiting_scaffolding_materials" });
  assert.deepEqual(m("The pipe has been fitted, but some work is still pending."), { stageKey: null, statusKey: "pending" });
  // Measuring stages are retired: no stage suggestion.
  assert.deepEqual(m("Measurement is done."), { stageKey: null, statusKey: null });
  assert.deepEqual(m("Measurement is not done."), { stageKey: null, statusKey: null });
  // "Structure completed" is retired: structure work is the one "Building the structure" stage.
  assert.deepEqual(m("The structure has been completed. The work is completed."), { stageKey: "structure_building", statusKey: "done" });
  assert.equal(m("The RECD unit has not arrived yet.").statusKey, "material_not_arrived");
  assert.equal(m("Cladding is pending.").statusKey, "awaiting_scaffolding_materials");
  assert.equal(m("Work is postponed to tomorrow.").statusKey, "postpone_to_tomorrow");
  assert.equal(m("Work is postponed to Monday.").statusKey, "postpone_to_tomorrow");
  assert.deepEqual(m("Commissioning is completed."), { stageKey: null, statusKey: null });
  const s = (stageKey: string | null, current = "st-measure") => suggestFields({ stageKey, statusKey: null }, stages, statuses, current).stageDefinitionId;
  assert.equal(s("installing"), "st-install");
  assert.equal(s("measuring", "st-install"), null);
  assert.equal(s("commissioned"), null);
  // A retired stage is never pre-selected.
  const retired = stages.map((st) => (st.key === "installing" ? { ...st, active: false } : st));
  assert.equal(suggestFields({ stageKey: "installing", statusKey: null }, retired, statuses, "st-measure").stageDefinitionId, null);
  assert.equal(audioType("video/mp4"), null);
});

test("the API's webhook call: signed the way Activepieces verifies it, carrying audio and job identifiers only", async () => {
  let got: { url: string; headers: Record<string, string>; body: string } | null = null;
  const fake = (async (url: string, init: { headers: Record<string, string>; body: string }) => { got = { url, headers: init.headers, body: init.body }; return new Response("{}"); }) as unknown as typeof fetch;
  const flow = createVoiceFlow(() => ({ webhookUrl: "https://flow.example/hook", secret: "s3", callbackUrl: "https://api.example/voice-flow/callback" }), fake);
  await flow.send({ jobId: "j1", callbackToken: "t1", audio: AUDIO, dataUrlType: "audio/m-a" });
  const call = got!;
  const parsed = JSON.parse(call.body) as Record<string, string>;
  assert.deepEqual(Object.keys(parsed).sort(), ["audio", "callbackToken", "callbackUrl", "jobId"]);
  assert.equal(parsed.audio, "data:audio/m-a;base64," + AUDIO.toString("base64"));
  // catch_webhook HMAC: hex SHA-256 of the raw body (or of JSON.stringify of the parsed body).
  for (const raw of [call.body, JSON.stringify(parsed)]) assert.equal(call.headers["x-voice-signature"], crypto.createHmac("sha256", "s3").update(raw).digest("hex"));
  assert.equal(createVoiceFlow(() => ({ webhookUrl: "x" })).configured(), false);
});

test("flow definition: HMAC webhook, Sarvam HTTP steps with second-key fallback, callback in both branches, no keys inside", async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: any = await import(pathToFileURL(path.join(__dirname, "..", "scripts", "voiceFlow.mjs")).href);
  const { trigger } = mod.voiceFlowImport({ webhookSecret: "WEBHOOK-SECRET" });
  assert.equal(trigger.settings.input.authType, "hmac");
  const translate = trigger.nextAction, transcribe = translate.nextAction, router = transcribe.nextAction;
  // English: v4 translate mode with trade words. Native: v4 transcribe mode. Neither is told the language.
  const fields = (step: { settings: { input: { body: { data: { fieldName: string; fieldType: string; textFieldValue?: string }[] } } } }) =>
    Object.fromEntries(step.settings.input.body.data.filter((f) => f.fieldType === "text").map((f) => [f.fieldName, f.textFieldValue!]));
  const [key2Translate, key2Transcribe] = [router.children[0], router.children[0].nextAction];
  for (const step of [translate, key2Translate]) {
    assert.equal(step.settings.input.url, "https://api.sarvam.ai/speech-to-text");
    const { keyterms, ...rest } = fields(step);
    assert.deepEqual(rest, { model: "saaras:v4", mode: "translate" });
    const terms = JSON.parse(keyterms) as string[];
    for (const t of ["cladding", "RECD", "DG", "exhaust", "silencer"]) assert.ok(terms.includes(t), t);
    assert.ok(terms.length < 50 && terms.every((t) => t.length <= 64));
  }
  for (const step of [transcribe, key2Transcribe]) {
    assert.equal(step.settings.input.url, "https://api.sarvam.ai/speech-to-text");
    assert.deepEqual(fields(step), { model: "saaras:v4", mode: "transcribe" });
  }
  assert.equal(translate.settings.input.headers["api-subscription-key"], "{{connections.voice-sarvam-key-1.secret_text}}");
  assert.equal(router.settings.branches[0].conditions.length, 8);
  const [retry, ok] = router.children;
  assert.equal(retry.settings.input.headers["api-subscription-key"], "{{connections.voice-sarvam-key-2.secret_text}}");
  assert.equal(retry.nextAction.nextAction.name, "callback_key2");
  assert.equal(ok.name, "callback_key1");
  assert.equal(ok.settings.input.headers["x-voice-flow-secret"], "{{connections.voice-callback-secret.secret_text}}");
  assert.ok(mod.restoreFormSchemas(trigger).nextAction.settings.propertySettings.body.schema.data);
});

test("customer-facing code never touches the voice tables (customers see only the confirmed English comment)", () => {
  const src = path.join(__dirname, "..", "src");
  const list = [
    ...fs.readdirSync(path.join(src, "routes", "portal")).map((f) => path.join(src, "routes", "portal", f)),
    ...fs.readdirSync(path.join(src, "services")).filter((f) => f.startsWith("portal")).map((f) => path.join(src, "services", f)),
    path.join(src, "lib", "portalProjection.ts"), path.join(src, "routes", "sites.ts"),
    ...fs.readdirSync(path.join(src, "agent", "whatsapp")).map((f) => path.join(src, "agent", "whatsapp", f)),
  ];
  for (const f of list) assert.ok(!/voiceNote|siteStageEventVoice|voiceTranscriptionJob|nativeText/i.test(fs.readFileSync(f, "utf8")), f);
  assert.ok(ROLE_DEFINITIONS[ROLE_KEY.ERECTION_ENGINEER].permissions.includes(PERMISSION_KEY.CHANGE_SITE_STATUS));
});
