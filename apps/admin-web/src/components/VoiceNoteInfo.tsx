"use client";

import { openFileFromApi } from "@/lib/apiClient";
import { languageLabel } from "@/lib/voiceStatus";

export interface VoiceNote { id: string; stageEventId: string; language: string; nativeText: string }

/** Under a timeline entry that was spoken: the native transcript and the original recording (staff only). */
export default function VoiceNoteInfo({ siteId, note, onError }: { siteId: string; note: VoiceNote; onError: (m: string) => void }) {
  return (
    <div className="mt-1 text-xs text-gray-500">
      🎤 {languageLabel(note.language)}: <span lang={note.language}>{note.nativeText}</span>{" "}
      <button
        type="button"
        className="underline"
        onClick={() => openFileFromApi(`/sites/${siteId}/voice-notes/${note.id}/audio`).catch(() => onError("Could not open the recording"))}
      >
        Play recording
      </button>
    </div>
  );
}
