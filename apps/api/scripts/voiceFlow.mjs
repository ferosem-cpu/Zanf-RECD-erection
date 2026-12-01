/** Definition of the Activepieces flow "Zan voice status (Sarvam)". Holds no secrets: the Sarvam keys and the callback
 *  secret are Activepieces connections; the webhook HMAC secret is passed in by whoever applies the flow.
 *
 *  webhook (HMAC) -> Sarvam translate + transcribe (key 1) -> if 401/402/403/429, both again (key 2) -> callback.
 *  Apply: POST /v1/flows/{id} {type:"IMPORT_FLOW",request:voiceFlowImport(...)} then LOCK_AND_PUBLISH. */
export const CONNECTIONS = { key1: "voice-sarvam-key-1", key2: "voice-sarvam-key-2", callback: "voice-callback-secret" };
// Dot form only: the bracket form resolves to an empty string (checked 1 Dec 2026).
const connection = (id) => "{{connections." + id + ".secret_text}}";
// Both calls auto-detect the language: no language_code is sent.
const STT = "https://api.sarvam.ai/speech-to-text";
/** Trade words Sarvam v4 should expect (keyterm prompting: at most 50 terms of 64 characters). Without them the Tamil
 *  "cladding" has been heard as "clotting". */
export const KEYTERMS = ["cladding", "RECD", "DG", "exhaust", "silencer", "DG set", "exhaust pipe", "insulation", "scaffolding", "flange", "bellows", "ducting", "commissioning"];
/** English: v4 translate mode (keyterms are v4 only). */
export const TRANSLATE = { url: STT, fields: { model: "saaras:v4", mode: "translate", keyterms: JSON.stringify(KEYTERMS) } };
/** The words as spoken, in the spoken language. */
export const TRANSCRIBE = { url: STT, fields: { model: "saaras:v4", mode: "transcribe" } };
export const RETRY_STATUSES = [401, 402, 403, 429];
const body = (key) => "{{trigger['body']['" + key + "']}}";

// The engine only turns the base64 audio into a file when the step carries the schema of the dynamic form body.
const text = (displayName, required, type = "SHORT_TEXT") => ({ type, displayName, required });
const FORM_SETTINGS = { body: { type: "MANUAL", schema: { data: { type: "ARRAY", displayName: "Form Data", required: true, properties: {
  fieldName: text("Field Name", true),
  fieldType: { type: "STATIC_DROPDOWN", displayName: "Field Type", required: true, options: { disabled: false, options: [{ label: "Text", value: "text" }, { label: "File", value: "file" }] } },
  textFieldValue: text("Text Field Value", false, "LONG_TEXT"),
  fileFieldValue: text("File Field Value", false, "FILE"),
} } } } };

const http = (name, displayName, input, nextAction) => ({
  name, displayName, type: "PIECE", valid: true, lastUpdatedDate: new Date().toISOString(),
  settings: {
    pieceName: "@activepieces/piece-http", pieceVersion: "~0.13.4", actionName: "send_request", propertySettings: input.body_type === "form_data" ? FORM_SETTINGS : {}, errorHandlingOptions: {},
    input: { method: "POST", authType: "NONE", authFields: {}, queryParams: {}, failureMode: "continue_all", ...input },
  },
  ...(nextAction ? { nextAction } : {}),
});

const sarvam = (name, call, keyHeader, nextAction) => http(name, name, {
  url: call.url,
  headers: { "api-subscription-key": keyHeader },
  timeout: 40,
  body_type: "form_data",
  body: { data: [
    { fieldName: "file", fieldType: "file", fileFieldValue: body("audio") },
    ...Object.entries(call.fields).map(([fieldName, textFieldValue]) => ({ fieldName, fieldType: "text", textFieldValue })),
  ] },
}, nextAction);

/** What the API is told about one Sarvam step: success status/body, or the failure status. Never the request. */
const result = (step) => ({ status: "{{" + step + "['status']}}", body: "{{" + step + "['body']}}", errorStatus: "{{" + step + "['response']['status']}}" });

export function voiceFlowImport({ webhookSecret, displayName = "Zan voice status (Sarvam)", key1Header = connection(CONNECTIONS.key1) }) {
  // One callback per branch: a step cannot refer to steps of a branch that did not run.
  const callback = (name, steps) => http(name, "Send result to the API", {
    url: body("callbackUrl"),
    headers: { "x-voice-flow-secret": connection(CONNECTIONS.callback), "x-voice-callback-token": body("callbackToken") },
    timeout: 30,
    failureMode: "retry_5xx",
    body_type: "json",
    body: { data: { jobId: body("jobId"), ...Object.fromEntries(Object.entries(steps).map(([field, step]) => [field, result(step)])) } },
  });
  const first = { translate1: "translate_1", transcribe1: "transcribe_1" };
  const key2 = sarvam("translate_2", TRANSLATE, connection(CONNECTIONS.key2),
    sarvam("transcribe_2", TRANSCRIBE, connection(CONNECTIONS.key2), callback("callback_key2", { ...first, translate2: "translate_2", transcribe2: "transcribe_2" })));
  const router = {
    name: "key_fallback", displayName: "Second Sarvam key if the first is refused", type: "ROUTER", valid: true, lastUpdatedDate: new Date().toISOString(),
    settings: {
      executionType: "EXECUTE_FIRST_MATCH",
      propertySettings: {},
      branches: [
        { branchType: "CONDITION", branchName: "first key refused", conditions: ["translate_1", "transcribe_1"].flatMap((step) => RETRY_STATUSES.map((code) => [{ firstValue: "{{" + step + "['response']['status']}}", operator: "NUMBER_IS_EQUAL_TO", secondValue: String(code) }])) },
        { branchType: "FALLBACK", branchName: "first key worked" },
      ],
    },
    children: [key2, callback("callback_key1", first)],
  };
  const trigger = {
    name: "trigger", displayName: "Voice note from the API", type: "PIECE_TRIGGER", valid: true, lastUpdatedDate: new Date().toISOString(),
    settings: {
      pieceName: "@activepieces/piece-webhook", pieceVersion: "~0.1.44", triggerName: "catch_webhook", propertySettings: {},
      input: { authType: "hmac", authFields: { hmacHeaderName: "x-voice-signature", hmacSecret: webhookSecret, hmacAlgorithm: "sha256", hmacEncoding: "hex", hmacSignaturePrefix: "" } },
    },
    nextAction: sarvam("translate_1", TRANSLATE, key1Header, sarvam("transcribe_1", TRANSCRIBE, key1Header, router)),
  };
  return { displayName, trigger, schemaVersion: null, notes: null };
}

/** IMPORT_FLOW without a schemaVersion migrates the flow and drops propertySettings.schema. So: import, read the saved
 *  trigger back, run it through this, and import again with the saved version's schemaVersion. */
export function restoreFormSchemas(step) {
  if (!step) return step;
  if (step.settings?.input?.body_type === "form_data") step.settings.propertySettings.body = FORM_SETTINGS.body;
  restoreFormSchemas(step.nextAction);
  (step.children ?? []).forEach(restoreFormSchemas);
  return step;
}
