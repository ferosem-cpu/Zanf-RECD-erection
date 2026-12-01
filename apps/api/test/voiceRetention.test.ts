import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { expireVoiceNotes, VOICE_RETENTION_MS, type ExpiringVoiceNote, type VoiceRetentionStore } from "../src/services/voiceRetention";
import { createVoiceRetentionCronRouter } from "../src/routes/voiceRetentionCron";

const NOW = new Date("2026-12-10T00:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const DAY = 86_400_000;

function fixture(rows: (ExpiringVoiceNote & { createdAt: Date })[], broken: string[] = []) {
  const calls: string[] = [];
  const store: VoiceRetentionStore = {
    listCreatedBefore: async (cutoff, limit) => rows.filter((r) => r.createdAt < cutoff).sort((a, b) => +a.createdAt - +b.createdAt).slice(0, limit),
    remove: async (id) => { calls.push("row " + id); const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); },
  };
  const removeFile = async (path: string) => { if (broken.includes(path)) throw new Error("Drive 500 for " + path); calls.push("file " + path); };
  const logs: string[] = [];
  const run = () => expireVoiceNotes({ now: NOW, store, removeFile, log: (m) => logs.push(m) });
  return { rows, calls, logs, run };
}
const row = (id: string, age: number, audioStoragePath = "drive:" + id) => ({ id, audioStoragePath, createdAt: ago(age) });

test("retention is three days: older notes lose the Drive file, then the row; newer ones are kept", async () => {
  assert.equal(VOICE_RETENTION_MS, 3 * DAY);
  const f = fixture([row("old", 3 * DAY + 1), row("edge", 3 * DAY), row("new", DAY)]);
  assert.deepEqual(await f.run(), { expired: 1, deleted: 1, failed: 0 });
  assert.deepEqual(f.calls, ["file drive:old", "row old"]);
  assert.deepEqual(f.rows.map((r) => r.id), ["edge", "new"]);
});

test("running again deletes nothing", async () => {
  const f = fixture([row("old", 5 * DAY)]);
  await f.run();
  assert.deepEqual(await f.run(), { expired: 0, deleted: 0, failed: 0 });
});

test("a row with no Drive file reference is still removed", async () => {
  const f = fixture([row("empty", 5 * DAY, ""), row("odd", 4 * DAY, "somewhere/else")]);
  assert.deepEqual(await f.run(), { expired: 2, deleted: 2, failed: 0 });
  assert.deepEqual(f.calls, ["row empty", "row odd"]);
});

test("if Drive refuses, the row is kept for the next run, the others still go, and only counts are logged", async () => {
  const f = fixture([row("stuck", 6 * DAY), row("fine", 5 * DAY)], ["drive:stuck"]);
  assert.deepEqual(await f.run(), { expired: 2, deleted: 1, failed: 1 });
  assert.deepEqual(f.rows.map((r) => r.id), ["stuck"]);
  assert.deepEqual(f.logs, ["voice retention: expired=2 deleted=1 failed=1"]);
});

test("cron route: needs Bearer CRON_SECRET, fails closed without it, answers counts", async () => {
  let runs = 0;
  let secret: string | undefined = "cron-s";
  const app = express();
  app.use("/agent", createVoiceRetentionCronRouter({ secret: () => secret, run: async () => { runs++; return { expired: 1, deleted: 1, failed: 0 }; } }));
  const server = app.listen(0);
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/agent/cron/expire-voice-notes";
  const get = (auth?: string) => fetch(url, { headers: auth ? { authorization: auth } : {} });
  try {
    assert.equal((await get()).status, 401);
    assert.equal((await get("Bearer wrong")).status, 401);
    secret = undefined;
    assert.equal((await get("Bearer undefined")).status, 401);
    assert.equal(runs, 0);
    secret = "cron-s";
    const ok = await get("Bearer cron-s");
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { expired: 1, deleted: 1, failed: 0 });
  } finally { server.close(); }
});
