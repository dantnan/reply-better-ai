import { FIX_STYLE } from "../lib/fixes.js";
import browser from "../lib/browser.js";
import { storage } from "../lib/storage.js";
import { isTextInput, isImproveTarget, readText, writeText } from "./text-target.js";
import {
  injectStyles, ensureButton, getButton, setButtonMode, setButtonVisible,
  setButtonLoading, positionButton, removeButton, showToast,
} from "./button-injector.js";
import { tryExpandSnippet } from "./snippet-expander.js";
import { openPanel, isPanelOpen, closePanel } from "./panel.js";
import { DEFAULT_STYLE, DEFAULT_CLICK_MODE, DEFAULT_MODEL } from "../lib/constants.js";
import { isSiteDisabled, withSiteDisabled, withSiteEnabled, languageForSite, withSiteLanguage } from "../lib/sites.js";
import { shouldShowWhatsNew, whatsNewAfterShown, whatsNewDismissed } from "../lib/whats-new.js";

const DEFAULT_SETTINGS = Object.freeze({
  enableInlineButton: true,
  messageType: DEFAULT_STYLE,
  inlineClickMode: DEFAULT_CLICK_MODE,
  model: DEFAULT_MODEL,
  replyConsent: false,
  savedPrompts: [],
  snippets: [],
  disabledSites: [],
  languageBySite: {},
  whatsNew: null,
});
const settings = { ...DEFAULT_SETTINGS };

let activeField = null;

async function loadSettings() {
  try {
    const stored = await storage.get([
      "enableInlineButton", "messageType", "inlineClickMode",
      "model", "replyConsent", "savedPrompts", "snippets", "disabledSites", "languageBySite", "whatsNew",
    ]);
    if (stored.enableInlineButton !== undefined) settings.enableInlineButton = stored.enableInlineButton;
    if (stored.messageType) settings.messageType = stored.messageType;
    if (stored.inlineClickMode) settings.inlineClickMode = stored.inlineClickMode;
    if (stored.model) settings.model = stored.model;
    if (stored.replyConsent !== undefined) settings.replyConsent = stored.replyConsent;
    if (Array.isArray(stored.savedPrompts)) settings.savedPrompts = stored.savedPrompts;
    if (Array.isArray(stored.snippets)) settings.snippets = stored.snippets;
    if (Array.isArray(stored.disabledSites)) settings.disabledSites = stored.disabledSites;
    if (stored.languageBySite && typeof stored.languageBySite === "object") settings.languageBySite = stored.languageBySite;
    if (stored.whatsNew && typeof stored.whatsNew === "object") settings.whatsNew = stored.whatsNew;
  } catch (e) {
    // Fail closed: a user who turned the inline button off shouldn't see it back when storage hiccups.
    console.warn("[content] settings load failed; disabling inline UI:", e?.message);
    settings.enableInlineButton = false;
  }
}

// "Turn off on this site": no button, no panel, no snippets, no shortcut here.
function siteOff() {
  return isSiteDisabled(settings.disabledSites, location.hostname);
}

function siteLanguage() {
  return languageForSite(settings.languageBySite, location.hostname);
}

async function rememberSiteLanguage(code) {
  try {
    const { languageBySite } = await storage.get(["languageBySite"]);
    const next = withSiteLanguage(languageBySite, location.hostname, code);
    settings.languageBySite = next;
    await storage.set({ languageBySite: next });
  } catch (e) {
    console.warn("[content] could not save the site language:", e?.message);
  }
}

async function setSiteDisabled(off) {
  const { disabledSites } = await storage.get(["disabledSites"]);
  const next = off ? withSiteDisabled(disabledSites, location.hostname) : withSiteEnabled(disabledSites, location.hostname);
  settings.disabledSites = next;
  await storage.set({ disabledSites: next });
}

function saveWhatsNew(next) {
  settings.whatsNew = next;
  storage.set({ whatsNew: next }).catch(e => console.warn("[content] could not save the New line state:", e?.message));
}

async function turnOffOnThisSite() {
  closePanel();
  removeButton();
  activeField = null;
  try {
    await setSiteDisabled(true);
  } catch (e) {
    console.error("[content] could not turn off on this site:", e);
    showToast("Couldn't save that. Try again.", { type: "error" });
    return;
  }
  showToast(`Reply Better AI is off on ${location.hostname}. Turn it back on in settings.`, {
    type: "info",
    duration: 8000,
    action: { label: "Undo", fn: () => { setSiteDisabled(false).catch(() => {}); } },
  });
}

// Reply when the user has selected text elsewhere on the page; improve when
// they've typed a draft in the field; reply (the friendly default) when empty.
function hasReplySelection(field) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return false;
  if (!sel.toString().trim()) return false;
  // A selection entirely inside the compose field is the user's own draft, not
  // a reply target — ignore it.
  if (field && sel.anchorNode && field.contains(sel.anchorNode) && field.contains(sel.focusNode)) return false;
  return true;
}

function detectMode(field) {
  if (hasReplySelection(field)) return "reply";
  if (field && readText(field).trim()) return "improve";
  return "reply";
}

function onButtonClick() {
  if (!activeField) return;
  const mode = detectMode(activeField);
  setButtonMode(mode);
  if (mode === "improve" && settings.inlineClickMode === "instant") {
    improveInstant(activeField);
    return;
  }
  openPanelFor(activeField, mode);
}

function openPanelFor(field, mode) {
  const button = getButton();
  if (!button) return;
  const previous = readText(field);
  openPanel({
    anchorButton: button,
    field,
    mode,
    draft: previous,
    settings,
    language: siteLanguage(),
    onLanguageChange: rememberSiteLanguage,
    onTurnOffSite: turnOffOnThisSite,
    showWhatsNew: shouldShowWhatsNew(settings.whatsNew),
    onWhatsNewShown: () => saveWhatsNew(whatsNewAfterShown(settings.whatsNew)),
    onWhatsNewDismiss: () => saveWhatsNew(whatsNewDismissed()),
    onInsert: (result, style) => {
      writeText(field, result);
      field.focus();
      showToast(style === FIX_STYLE ? "Your message was updated." : mode === "improve" ? "Your message was polished." : "Reply inserted.", {
        type: "success",
        duration: 6000,
        action: { label: "Undo", fn: () => { writeText(field, previous); field.focus(); } },
      });
    },
  });
}

async function improveInstant(field) {
  const text = readText(field);
  if (!text.trim()) return;
  const previous = text;
  field.focus();
  setButtonLoading(true);
  try {
    const response = await sendMessage({
      action: "improveText",
      text,
      messageType: settings.messageType,
      language: siteLanguage(),
    }, 60000);
    if (response?.improvedText) {
      writeText(field, response.improvedText);
      field.focus();
      const left = Array.isArray(response.avoided) ? response.avoided : [];
      showToast(left.length ? `Text improved. Still contains: ${left.join(", ")}` : "Text improved.", {
        type: "success",
        duration: 6000,
        action: { label: "Undo", fn: () => { writeText(field, previous); field.focus(); } },
      });
    } else if (response?.error) {
      showToast(response.error, { type: "error" });
    } else {
      showToast("Empty response from the model. Try again.", { type: "error" });
    }
  } catch (err) {
    console.error("[content] improve failed:", err);
    let msg = err.message || "Unexpected error.";
    if (msg.includes("Receiving end does not exist")) msg = "The extension may be reloading. Refresh this page and try again.";
    else if (msg.includes("timed out")) msg = "Request timed out. The model is busy — try again in a moment.";
    showToast(msg, { type: "error" });
  } finally {
    setButtonLoading(false);
  }
}

function sendMessage(payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
    browser.runtime.sendMessage(payload)
      .then(response => {
        clearTimeout(timer);
        if (response === undefined || response === null) reject(new Error("Empty response from background"));
        else resolve(response);
      })
      .catch(err => { clearTimeout(timer); reject(err); });
  });
}

// Show + position the morph button for a field, reflecting the current mode.
function showButtonFor(field) {
  if (!settings.enableInlineButton || siteOff() || !isImproveTarget(field)) return;
  ensureButton(onButtonClick);
  setButtonMode(detectMode(field));
  setButtonVisible(true);
  positionButton(field);
}

function hideButton() {
  setButtonVisible(false);
}

function refreshButton() {
  if (!activeField || !getButton()) return;
  setButtonMode(detectMode(activeField));
  positionButton(activeField);
}

function handleFocus(event) {
  if (!isTextInput(event.target)) return;
  activeField = event.target;
  // A field that doesn't get the button (a one-line search box, or the site is
  // off) must also take it away from the field focus just left.
  if (settings.enableInlineButton && !siteOff() && isImproveTarget(activeField)) showButtonFor(activeField);
  else hideButton();
}

function handleBlur(event) {
  if (!isTextInput(event.target)) return;
  if (isPanelOpen()) return; // interacting with the panel blurs the field; keep the button
  const target = event.target;
  setTimeout(() => {
    if (document.activeElement === target) return;
    if (isPanelOpen()) return;
    // Keep the button alive while the user is selecting the text they want to
    // reply to — selecting in the page blurs the composer, but that's exactly
    // when the reply button is needed. Reposition stays anchored to the field.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) { setButtonMode("reply"); return; }
    // Focus moved straight to another field: its focus handler already showed
    // or hid the button for it. Hiding here would take the button away from
    // the field the user is now typing in.
    if (activeField && activeField !== target && document.activeElement === activeField) return;
    hideButton();
    if (activeField === target) activeField = null;
  }, 200);
}

function handleInput(event) {
  const element = event.target;
  if (!isTextInput(element)) return;
  if (settings.enableInlineButton && activeField === element) refreshButton();
  if (settings.snippets.length > 0 && !siteOff()) tryExpandSnippet(element, settings.snippets);
}

function handleSelectionChange() {
  if (!activeField || !getButton() || isPanelOpen()) return;
  setButtonMode(detectMode(activeField));
}

function handleReposition() {
  if (!activeField || !getButton()) return;
  positionButton(activeField);
}

// Keyboard shortcut relay. The worker can't see the page, so it just tells us
// the shortcut fired; everything about which field and which mode is decided
// here, exactly as if the inline button had been clicked.
function handleShortcut() {
  const focused = isTextInput(document.activeElement) ? document.activeElement : null;
  // Only fall back to the last field in the reply flow: selecting the message
  // you are replying to moves focus out of the composer. Otherwise the tracked
  // field can be stale (closing the panel leaves focus on the page, and no blur
  // fires to clear it), and the shortcut would act on a field the user left.
  const field = focused || (activeField && hasReplySelection(activeField) ? activeField : null);
  if (!field || !isImproveTarget(field)) {
    showToast("Put the cursor in a text field first.", { type: "error" });
    return;
  }
  if (!settings.enableInlineButton) {
    showToast("Turn the inline button back on in settings to use the shortcut.", { type: "error" });
    return;
  }
  if (siteOff()) {
    showToast("Reply Better AI is off on this site. Turn it back on in settings.", { type: "error" });
    return;
  }
  activeField = field;
  showButtonFor(field);
  onButtonClick();
}

browser.runtime.onMessage.addListener(message => {
  if (message?.action !== "shortcut") return;
  handleShortcut();
  return Promise.resolve({ ok: true });
});

const WATCHED_KEYS = ["enableInlineButton", "messageType", "inlineClickMode", "model", "replyConsent", "savedPrompts", "snippets", "disabledSites", "languageBySite", "whatsNew"];

async function init() {
  await loadSettings();
  injectStyles();
  document.addEventListener("focus", handleFocus, true);
  document.addEventListener("blur", handleBlur, true);
  document.addEventListener("input", handleInput, true);
  document.addEventListener("selectionchange", handleSelectionChange);
  window.addEventListener("scroll", handleReposition, true);
  window.addEventListener("resize", handleReposition);

  // storage.onChanged avoids needing tabs.sendMessage host_permissions.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let touched = false;
    for (const key of WATCHED_KEYS) {
      if (!(key in changes)) continue;
      const newValue = changes[key].newValue;
      settings[key] = newValue !== undefined ? newValue : DEFAULT_SETTINGS[key];
      touched = true;
    }
    if (!touched) return;
    // Turning the site off (here or from settings) closes everything at once,
    // even mid-panel; other changes wait until the panel is closed.
    if (!settings.enableInlineButton || siteOff()) { closePanel(); removeButton(); activeField = null; }
    else if (!isPanelOpen() && activeField) showButtonFor(activeField);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
