import { storage } from "../lib/storage.js";
import { resolveModelSelection } from "../lib/models-cache.js";
import { DEFAULT_MODEL, DEFAULT_ENGINE, OPENROUTER_BASE, GROQ_BASE, GROQ_DEFAULT_MODEL, GROQ_REQUEST_EXTRAS } from "../lib/constants.js";
import { makeCloudEngine } from "./cloud.js";
import { onDeviceEngine } from "./ondevice.js";
import { makeLocalEngine } from "./local.js";

// Premium cloud engine: the existing OpenRouter path (model picker + Auto).
const openrouterEngine = makeCloudEngine({
  id: "openrouter",
  label: "OpenRouter",
  baseUrl: OPENROUTER_BASE,
  keyName: "apiKey",
  resolveModel: async () => {
    const { model } = await storage.get(["model"]);
    return resolveModelSelection(model || DEFAULT_MODEL); // -> { model } or { models }
  },
});

// Cloud-free engine: Groq (the user's own free key), fast, generous per-user limit.
const groqEngine = makeCloudEngine({
  id: "groq",
  label: "Groq · free",
  baseUrl: GROQ_BASE,
  keyName: "groqApiKey",
  resolveModel: async () => ({ model: GROQ_DEFAULT_MODEL }),
  requestExtras: GROQ_REQUEST_EXTRAS,
  quotaKey: "groqQuota",
});

// Local (Ollama / LM Studio / OpenAI-compatible): opt-in, keyless, user-run.
const localEngine = makeLocalEngine();

export const ENGINES = { ondevice: onDeviceEngine, groq: groqEngine, openrouter: openrouterEngine, local: localEngine };

// Pure: pick the engine id from already-gathered inputs (unit-testable). Local
// is reachable only via an explicit setting (the line below) — it is never
// chosen by "auto", so an unreachable localhost can't tax auto-resolution.
export function resolveEngineId({ engineSetting, onDeviceAvail, hasGroqKey, hasOpenRouterKey }) {
  if (engineSetting && engineSetting !== "auto" && engineSetting in ENGINES) return engineSetting;
  if (onDeviceAvail === "ready" || onDeviceAvail === "downloadable") return "ondevice";
  if (hasGroqKey) return "groq";
  return "openrouter";
}

// Pure: which API-key fields the settings UI should show for a chosen engine.
// Drives the contextual key field so a user who picks OpenRouter sees the
// OpenRouter field (not Groq's), and an on-device user sees none. "auto" can use
// either cloud key as a fallback, so it shows both.
export function engineKeyVisibility(engine) {
  switch (engine) {
    case "ondevice": return { groq: false, openrouter: false };
    case "local": return { groq: false, openrouter: false }; // keyless; configured in the Local server card
    case "groq": return { groq: true, openrouter: false };
    case "openrouter": return { groq: false, openrouter: true };
    default: return { groq: true, openrouter: true }; // auto / unknown
  }
}

// Pure: whether the OpenRouter model picker is relevant for a chosen engine.
// on-device, Groq, and local each use their own fixed/own-configured model, so
// the Model section shows a read-only summary for them instead of the picker;
// OpenRouter (and Auto, which may route to it) show the picker.
export function engineUsesModelPicker(engine) {
  return engine !== "ondevice" && engine !== "groq" && engine !== "local";
}

// Pure: read-only label of the model a fixed-model engine uses, for the Model
// section when there's no picker. Returns null for picker engines (openrouter /
// auto). The local engine's model is dynamic, so it's resolved by the caller.
export function engineModelSummary(engine) {
  switch (engine) {
    case "ondevice": return "Gemini Nano · runs on your device";
    case "groq": return "GPT-OSS 120B · via Groq";
    default: return null;
  }
}

// True when the on-device engine is registered and usable on this device — lets
// surfaces (e.g. the popup first-run gate) treat a no-key user as ready.
export async function isOnDeviceUsable() {
  return ENGINES.ondevice ? (await ENGINES.ondevice.availability()) !== "unsupported" : false;
}

// Whether the user has any engine set up, for the popup's first-run card. A
// local server counts only when it is the chosen engine: "auto" never uses it.
export async function hasUsableEngine() {
  const { engine, apiKey, groqApiKey, localBaseUrl } = await storage.get(["engine", "apiKey", "groqApiKey", "localBaseUrl"]);
  if (apiKey || groqApiKey) return true;
  if (engine === "local" && localBaseUrl) return true;
  return isOnDeviceUsable();
}

// Active engine first, then fallbacks — but only when the user left the setting
// on "auto". Picking On-device or Local is a statement about where the text may
// go, and docs/privacy.md promises it stays there; silently retrying on Groq or
// OpenRouter because a key happens to exist would send the text to a cloud the
// user deliberately did not choose. An explicit choice fails loudly instead.
export async function orderedEngines() {
  const active = await resolveActiveEngine();
  const { engine, groqApiKey, apiKey } = await storage.get(["engine", "groqApiKey", "apiKey"]);
  const setting = engine || DEFAULT_ENGINE;
  if (setting !== "auto") return [active];

  const onDeviceAvail = await ENGINES.ondevice.availability();
  const chain = [active];
  const add = (eng, usable) => { if (usable && eng && !chain.includes(eng)) chain.push(eng); };
  add(ENGINES.ondevice, onDeviceAvail === "ready" || onDeviceAvail === "downloadable");
  add(ENGINES.groq, !!groqApiKey);
  add(ENGINES.openrouter, !!apiKey);
  return chain;
}

// Display info for the currently-active engine — for the popup/panel "running
// on: …" label. Must be resolved where the on-device global exists (popup or
// service worker), not a content script.
export async function describeActiveEngine() {
  const engine = await resolveActiveEngine();
  return { id: engine.id, label: engine.label, kind: engine.kind };
}

export async function resolveActiveEngine() {
  const { engine, groqApiKey, apiKey } = await storage.get(["engine", "groqApiKey", "apiKey"]);
  // An explicit choice doesn't depend on on-device availability, so don't ask
  // (the browser API can be slow or hang; see ondevice.js).
  const explicit = engine && engine !== "auto" && engine in ENGINES;
  const onDeviceAvail = !explicit && ENGINES.ondevice ? await ENGINES.ondevice.availability() : "unsupported";
  const id = resolveEngineId({
    engineSetting: engine,
    onDeviceAvail,
    hasGroqKey: !!groqApiKey,
    hasOpenRouterKey: !!apiKey,
  });
  return ENGINES[id] || ENGINES.openrouter;
}
