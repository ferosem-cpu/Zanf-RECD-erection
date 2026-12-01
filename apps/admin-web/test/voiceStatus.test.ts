import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyTranscription, confirmBody, languageLabel, MAX_RECORDING_MS, pickRecordingType, transcribePath, waitForTranscription, type Transcription } from "../src/lib/voiceStatus";

const form = { stageId: "st-1", statusId: "so-1", comment: "" };
const audio = { base64: "QUJD", mimeType: "audio/webm" };
const t: Transcription = {
  language: "ml", nativeText: "പൈപ്പ് ഘടിപ്പിച്ചു", english: "Pipe fixed.", voiceToken: "tok",
  suggestion: { stageDefinitionId: "st-2", statusOptionId: null },
};

test("transcription fills the English comment and only the suggested fields, keeping the native text", () => {
  const r = applyTranscription(form, t, audio);
  assert.deepEqual(r.form, { stageId: "st-2", statusId: "so-1", comment: "Pipe fixed." });
  assert.deepEqual(r.draft.suggested, { stage: true, status: false });
  assert.equal(r.draft.nativeText, t.nativeText);
});

test("no suggestion leaves stage and status alone", () => {
  const r = applyTranscription(form, { ...t, suggestion: { stageDefinitionId: null, statusOptionId: null } }, audio);
  assert.deepEqual(r.form, { ...form, comment: "Pipe fixed." });
  assert.deepEqual(r.draft.suggested, { stage: false, status: false });
});

test("discard / re-record go back to the values from before the voice note", () => {
  const first = applyTranscription(form, t, audio);
  assert.deepEqual(first.draft.before, form);
  const again = applyTranscription(first.draft.before, { ...t, english: "Second take.", suggestion: { stageDefinitionId: null, statusOptionId: null } }, audio);
  assert.deepEqual(again.form, { stageId: "st-1", statusId: "so-1", comment: "Second take." });
});

test("confirm sends the edited form together with the recording that was transcribed", () => {
  const r = applyTranscription(form, t, audio);
  assert.deepEqual(confirmBody({ ...r.form, comment: "  Pipe fixed, cladding pending.  ", stageId: "st-1" }, r.draft), {
    stageDefinitionId: "st-1", statusOptionId: "so-1", comment: "Pipe fixed, cladding pending.",
    audioBase64: "QUJD", mimeType: "audio/webm", voiceToken: "tok",
  });
});

test("polls until the transcription is ready, gives up after a minute, and stays under the 30 s speech limit", async () => {
  let calls = 0;
  const got = await waitForTranscription(async () => (++calls < 3 ? { status: "pending" } : t), async () => {});
  assert.equal(got, t);
  assert.equal(calls, 3);
  let clock = 0;
  await assert.rejects(waitForTranscription(async () => ({ status: "pending" }), async (ms) => { clock += ms; }, () => clock), /too long/);
  assert.ok(MAX_RECORDING_MS < 30_000);
});

test("recording format per browser, and language names", () => {
  assert.equal(pickRecordingType(() => true), "audio/webm;codecs=opus");
  assert.equal(pickRecordingType((x) => x === "audio/mp4"), "audio/mp4");
  assert.equal(pickRecordingType(() => false), undefined);
  assert.match(languageLabel("kn"), /Kannada/);
  assert.match(languageLabel("ta"), /Tamil/);
  assert.equal(languageLabel("other"), "Other language");
});

test("the language is always detected: nothing is sent with the recording and there is no picker", () => {
  assert.equal(transcribePath("s1"), "/sites/s1/voice-status/transcribe");
  const component = readFileSync(new URL("../src/components/VoiceStatus.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(component, /<select|localStorage|language=/);
});
