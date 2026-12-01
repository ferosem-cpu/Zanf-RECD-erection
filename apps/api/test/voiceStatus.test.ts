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
import { createVoiceStatusRouter, type VoiceStatusDeps, type VoiceNoteRecord } from "../src/routes/voiceStatus";
import { audioType, MAX_AUDIO_BYTES, parseTranscription, readVoiceToken, signVoiceToken, suggestFields, VoiceUnavailableError, type TranscribeRequest, type TranscribeResult } from "../src/services/voiceStatus";
import { createGeminiTranscriber } from "../src/services/voiceTranscriber";

const stages = [
  { id: "st-measure", key: "measuring", label: "Measuring", sequenceOrder: 4 },
  { id: "st-install", key: "installing", label: "Installing", sequenceOrder: 8 },
  { id: "st-done", key: "commissioned", label: "Commissioned", sequenceOrder: 11 },
];
const statuses = [{ id: "so-pending", key: "pending", label: "Pending" }, { id: "so-done", key: "done", label: "Done" }];

// ---- fakes ----
let heard: TranscribeRequest | null;
let answer: TranscribeResult | Error;
let files: Map<string, Buffer>;
let saved: { siteId: string; data: Record<string, unknown>; userId: string; voice: Record<string, unknown> }[];
let notes: VoiceNoteRecord[];
let driveUp: boolean;
let saveError: Error | null;
let notified: number;
beforeEach(() => {
  heard = null; files = new Map(); saved = []; notes = []; driveUp = true; saveError = null; notified = 0;
  answer = { language: "ta", nativeText: "குழாய் பொருத்தியாச்சு", english: "The pipe is fixed.", stageKey: "installing", statusKey: "pending" };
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
  transcribe: async (r) => { heard = r; if (answer instanceof Error) throw answer; return answer; },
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
before(async () => {
  // Same order as index.ts: express.json (which ignores audio bodies) and then the router.
  const full = express();
  full.use(express.json({ limit: "10mb" }));
  full.use("/sites", createVoiceStatusRouter(deps));
  await new Promise<void>((r) => { server = full.listen(0, r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sites`;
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
const draft = async () => (await (await transcribe()).json()) as { voiceToken: string; english: string; nativeText: string; language: string; suggestion: Record<string, string | null> };

test("transcribe returns language, native transcript, English and suggestions, and stores nothing", async () => {
  const res = await transcribe("s1", {}, "?language=ta");
  assert.equal(res.status, 200);
  const j = (await res.json()) as Awaited<ReturnType<typeof draft>>;
  assert.equal(j.language, "ta");
  assert.equal(j.english, "The pipe is fixed.");
  assert.equal(j.nativeText, "குழாய் பொருத்தியாச்சு");
  assert.deepEqual(j.suggestion, { stageDefinitionId: "st-install", statusOptionId: "so-pending" });
  assert.equal(heard!.languageHint, "ta");
  assert.equal(heard!.geminiMimeType, "audio/webm");
  assert.equal(files.size + saved.length + notified, 0);
});

test("auto language gives no hint; iPhone audio/mp4 is sent as m4a", async () => {
  await transcribe("s1", { "content-type": "audio/mp4" }, "?language=auto");
  assert.equal(heard!.languageHint, null);
  assert.equal(heard!.geminiMimeType, "audio/m4a");
});

test("confirm saves the edited English with the recording and the server-held native transcript", async () => {
  const d = await draft();
  const res = await confirm({ voiceToken: d.voiceToken, comment: "Pipe fixed. Cladding pending." });
  assert.equal(res.status, 201);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].data.comment, "Pipe fixed. Cladding pending.");
  assert.equal(saved[0].userId, "u1");
  assert.equal(saved[0].voice.nativeText, "குழாய் பொருத்தியாச்சு");
  assert.equal(saved[0].voice.englishDraft, "The pipe is fixed.");
  assert.equal(saved[0].voice.language, "ta");
  assert.deepEqual(files.get(saved[0].voice.audioStoragePath as string), AUDIO);
  assert.equal(notified, 1);
});

test("re-record: only the take that is confirmed is stored; a token cannot be paired with another take", async () => {
  const first = await draft();
  const second = Buffer.from("second-take");
  answer = { language: "hi", nativeText: "पाइप लग गया", english: "Pipe is fitted.", stageKey: null, statusKey: null };
  const d2 = (await (await transcribe("s1", {}, "", second)).json()) as { voiceToken: string };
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
  assert.equal((await transcribe("sv", { "x-vendor": "v1" })).status, 200);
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

test("bad audio, oversize audio, no speech and provider failure", async () => {
  assert.equal((await transcribe("s1", { "content-type": "audio/amr" })).status, 415);
  assert.equal((await transcribe("s1", { "content-type": "text/plain" })).status, 415);
  assert.equal((await transcribe("s1", {}, "", Buffer.alloc(MAX_AUDIO_BYTES + 1))).status, 413);
  answer = { language: "other", nativeText: "", english: "", stageKey: null, statusKey: null };
  assert.equal((await transcribe()).status, 422);
  answer = new VoiceUnavailableError();
  assert.equal((await transcribe()).status, 503);
});

test("nothing is saved when storage is down; the stored file is removed when the database write fails", async () => {
  const d = await draft();
  driveUp = false;
  assert.equal((await confirm({ voiceToken: d.voiceToken })).status, 503);
  assert.equal(saved.length, 0);
  driveUp = true;
  saveError = Object.assign(new Error("dup"), { code: "P2002" });
  assert.equal((await confirm({ voiceToken: d.voiceToken })).status, 409);
  assert.equal(files.size, 0);
  assert.equal(notified, 0);
});

test("suggestions: only known keys, never backwards, never commissioned/sign-off", () => {
  const s = (stageKey: string | null, statusKey: string | null, current = "st-measure") => suggestFields({ stageKey, statusKey }, stages, statuses, current);
  assert.deepEqual(s("installing", "done"), { stageDefinitionId: "st-install", statusOptionId: "so-done" });
  assert.deepEqual(s("cladding", "maybe"), { stageDefinitionId: null, statusOptionId: null });
  assert.equal(s("measuring", null, "st-install").stageDefinitionId, null);
  assert.equal(s("commissioned", null).stageDefinitionId, null);
});

test("model reply parsing and audio types", () => {
  const r = parseTranscription('```json\n{"language":"ML","nativeText":"a","english":"b","stageKey":null,"statusKey":"done"}\n```');
  assert.deepEqual(r, { language: "ml", nativeText: "a", english: "b", stageKey: null, statusKey: "done" });
  assert.equal(parseTranscription('{"language":"fr","english":"x"}').language, "other");
  assert.throws(() => parseTranscription("sorry, no"), VoiceUnavailableError);
  assert.equal(audioType("video/mp4"), null);
});

test("Gemini call: audio and stage labels only, key in a header, falls back to the next provider, logs no content", async () => {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fakeFetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: init.body });
    if (calls.length === 1) return new Response("quota", { status: 429 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"language":"hi","nativeText":"काम पूरा","english":"Work done.","stageKey":null,"statusKey":"done"}' }] } }] });
  }) as unknown as typeof fetch;
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => { logs.push(m); };
  try {
    const t = createGeminiTranscriber(async () => [{ apiKey: "k1", model: "models/m1" }, { apiKey: "k2", model: "m2" }], fakeFetch);
    const r = await t({ audio: AUDIO, geminiMimeType: "audio/webm", languageHint: "hi", stages, statuses });
    assert.equal(r.english, "Work done.");
  } finally { console.warn = warn; }
  assert.ok(calls[1].url.endsWith("/models/m2:generateContent") && !calls[1].url.includes("k2"));
  assert.equal(calls[1].headers["x-goog-api-key"], "k2");
  assert.ok(calls[1].body.includes(AUDIO.toString("base64")) && calls[1].body.includes("Hindi") && calls[1].body.includes("installing"));
  assert.deepEqual(logs, ["voice-status: transcription provider answered HTTP 429"]);
  await assert.rejects(createGeminiTranscriber(async () => [], fakeFetch)({ audio: AUDIO, geminiMimeType: "audio/webm", languageHint: null, stages, statuses }), VoiceUnavailableError);
});

test("customer-facing code never touches the voice table (customers see only the confirmed English comment)", () => {
  const src = path.join(__dirname, "..", "src");
  const files = [
    ...fs.readdirSync(path.join(src, "routes", "portal")).map((f) => path.join(src, "routes", "portal", f)),
    ...fs.readdirSync(path.join(src, "services")).filter((f) => f.startsWith("portal")).map((f) => path.join(src, "services", f)),
    path.join(src, "lib", "portalProjection.ts"), path.join(src, "routes", "sites.ts"),
    ...fs.readdirSync(path.join(src, "agent", "whatsapp")).map((f) => path.join(src, "agent", "whatsapp", f)),
  ];
  for (const f of files) assert.ok(!/voiceNote|siteStageEventVoice|nativeText/i.test(fs.readFileSync(f, "utf8")), f);
  assert.ok(ROLE_DEFINITIONS[ROLE_KEY.ERECTION_ENGINEER].permissions.includes(PERMISSION_KEY.CHANGE_SITE_STATUS));
});
