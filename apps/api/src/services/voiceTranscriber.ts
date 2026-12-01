/** Gemini speech-to-text + translation in one call (native :generateContent, inline audio). Uses the Gemini
 *  provider already saved under Settings > Agent providers - no new key. Only the audio and the stage/status
 *  labels are sent: no site, customer or user details. */
import { buildPrompt, parseTranscription, VoiceUnavailableError, type Transcriber } from "./voiceStatus";

export interface GeminiConfig { apiKey: string; model: string }

export function createGeminiTranscriber(loadConfigs: () => Promise<GeminiConfig[]>, fetchImpl: typeof fetch = fetch): Transcriber {
  return async (req) => {
    const body = JSON.stringify({
      contents: [{ parts: [{ text: buildPrompt(req) }, { inline_data: { mime_type: req.geminiMimeType, data: req.audio.toString("base64") } }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    });
    for (const config of await loadConfigs()) {
      const model = encodeURIComponent(config.model.replace(/^models\//, ""));
      try {
        const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          signal: AbortSignal.timeout(45_000),
          headers: { "Content-Type": "application/json", "x-goog-api-key": config.apiKey },
          body,
        });
        if (!res.ok) {
          console.warn("voice-status: transcription provider answered HTTP " + res.status);
          continue;
        }
        const json = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
        const text = (json.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
        return parseTranscription(text);
      } catch (err) {
        // Name only: an error message could echo request content.
        console.warn("voice-status: transcription attempt failed (" + (err instanceof Error ? err.name : "unknown") + ")");
      }
    }
    throw new VoiceUnavailableError();
  };
}
