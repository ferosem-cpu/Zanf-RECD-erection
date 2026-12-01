"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/apiClient";
import { applyTranscription, languageLabel, LANGUAGE_CHOICES, MAX_RECORDING_MS, pickRecordingType, waitForTranscription, type FormFields, type Transcription, type VoiceDraft } from "@/lib/voiceStatus";

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Mic button above the status update form. It only fills the form; nothing is saved until the form is submitted. */
export default function VoiceStatus({ siteId, form, draft, onTranscribed, onDiscard }: {
  siteId: string;
  form: FormFields;
  draft: VoiceDraft | null;
  onTranscribed: (form: FormFields, draft: VoiceDraft) => void;
  onDiscard: () => void;
}) {
  const [language, setLanguage] = useState("auto");
  const [phase, setPhase] = useState<"idle" | "recording" | "working">("idle");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);
  // The form as it is when the transcription arrives, not as it was when recording started.
  const latest = useRef({ form, draft });
  latest.current = { form, draft };

  useEffect(() => {
    alive.current = true;
    setLanguage(window.localStorage.getItem("voice_language") ?? "auto");
    return () => {
      alive.current = false;
      if (stopTimer.current) clearTimeout(stopTimer.current);
      if (recorder.current?.state === "recording") recorder.current.stop();
    };
  }, []);

  async function start() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record. Open the page in Chrome or Safari, or type the update.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone not allowed. Allow the microphone for this site, or type the update.");
      return;
    }
    const type = pickRecordingType((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (stopTimer.current) clearTimeout(stopTimer.current);
      if (alive.current) void send(new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }));
    };
    recorder.current = rec;
    rec.start();
    setPhase("recording");
    stopTimer.current = setTimeout(() => { if (rec.state === "recording") rec.stop(); }, MAX_RECORDING_MS);
  }

  async function send(blob: Blob) {
    setPhase("working");
    try {
      const { jobId } = await api<{ jobId: string }>(`/sites/${siteId}/voice-status/transcribe?language=${language}`, {
        method: "POST",
        headers: { "Content-Type": blob.type },
        body: blob,
        timeoutMs: 45_000,
      });
      const t = await waitForTranscription(() => api<Transcription | { status: "pending" }>(`/sites/${siteId}/voice-status/jobs/${jobId}`, { timeoutMs: 15_000 }));
      const audio = { base64: await toBase64(blob), mimeType: blob.type };
      if (!alive.current) return;
      // A re-record starts again from the values the worker had before the first take.
      const base = latest.current.draft?.before ?? latest.current.form;
      const next = applyTranscription(base, t, audio);
      onTranscribed(next.form, next.draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not understand the recording. Try again, or type the update.");
    } finally {
      if (alive.current) setPhase("idle");
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-col sm:flex-row gap-2">
        <button
          type="button"
          onClick={() => (phase === "recording" ? recorder.current?.stop() : void start())}
          disabled={phase === "working"}
          className={phase === "recording" ? "rounded-lg bg-red-600 px-4 py-3 text-sm font-medium text-white" : "btn-primary px-4 py-3 text-sm"}
        >
          {phase === "recording" ? "■ Stop recording" : phase === "working" ? "Translating…" : draft ? "🎤 Record again" : "🎤 Speak the update"}
        </button>
        <select
          aria-label="Spoken language"
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
          value={language}
          disabled={phase !== "idle"}
          onChange={(e) => { setLanguage(e.target.value); window.localStorage.setItem("voice_language", e.target.value); }}
        >
          {LANGUAGE_CHOICES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
      </div>
      {phase === "recording" && <p className="text-xs text-red-600">Recording… speak, then press Stop (it stops by itself after 28 seconds).</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {draft && phase === "idle" && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-gray-800 space-y-1">
          <p className="font-medium">Not saved yet. Check the English comment below, correct it if needed, then confirm.</p>
          <p className="text-xs text-gray-500">Heard in {languageLabel(draft.language)}:</p>
          <p lang={draft.language}>{draft.nativeText}</p>
          {(draft.suggested.stage || draft.suggested.status) && (
            <p className="text-xs font-medium text-amber-800">
              {[draft.suggested.stage && "Stage", draft.suggested.status && "Status"].filter(Boolean).join(" and ")} filled from your voice - please check.
            </p>
          )}
          <button type="button" onClick={onDiscard} className="text-xs underline text-gray-600">Discard voice note</button>
        </div>
      )}
    </div>
  );
}
