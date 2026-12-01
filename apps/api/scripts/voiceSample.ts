/** Manual live check, not part of any test run: transcribes one audio file with your own Gemini key.
 *  GEMINI_API_KEY=... npx tsx scripts/voiceSample.ts clip.wav [ml|ta|kn|hi|en]   (never use a real person's recording) */
import fs from "node:fs";
import { VOICE_LANGUAGES, type VoiceLanguage } from "@recd/shared";
import { audioType } from "../src/services/voiceStatus";
import { createGeminiTranscriber } from "../src/services/voiceTranscriber";

async function main() {
  const [file, lang] = process.argv.slice(2);
  const apiKey = process.env.GEMINI_API_KEY;
  const ext = file?.split(".").pop() ?? "";
  const type = audioType({ wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/m4a", ogg: "audio/ogg", webm: "audio/webm" }[ext]);
  if (!file || !apiKey || !type) throw new Error("usage: GEMINI_API_KEY=... tsx scripts/voiceSample.ts <clip.wav|mp3|m4a|ogg|webm> [language]");
  const transcribe = createGeminiTranscriber(async () => [{ apiKey, model: process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite" }]);
  console.log(await transcribe({
    audio: fs.readFileSync(file), geminiMimeType: type.gemini,
    languageHint: (VOICE_LANGUAGES as readonly string[]).includes(lang) ? (lang as VoiceLanguage) : null,
    stages: [{ id: "1", key: "installing", label: "Installing" }, { id: "2", key: "testing", label: "Testing" }],
    statuses: [{ id: "1", key: "pending", label: "Pending" }, { id: "2", key: "done", label: "Done" }],
  }));
}
void main();
