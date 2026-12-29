/**
 * ChatPDF — Popup Controller
 *
 * Detects the active ChatGPT conversation, persists lightweight PDF layout
 * preferences in chrome.storage.local (never conversation text), triggers local
 * DOM extraction, hands the payload to pdf/viewer.html via transient in-memory
 * chrome.storage.session, and prevents duplicate concurrent exports.
 */
(function initChatPDFPopup() {
  "use strict";

  const SETTINGS_KEY = "chatpdf_settings";
  const PAYLOAD_PREFIX = "chatpdf_export_";
  const PAYLOAD_TTL_MS = 2 * 60 * 1000;
  const SUPPORTED_URL_RE = /^https:\/\/(?:chatgpt\.com|chat\.openai\.com)(?:\/|$)/i;

  const DEFAULT_SETTINGS = {
    pageSize: "a4",
    margin: "standard",
    theme: "botanical",
    includeHeaderFooter: true,
    includePageNumbers: true
  };

  const els = {
    badge: document.getElementById("status-badge"),
    convTitle: document.getElementById("conv-title"),
    convMeta: document.getElementById("conv-meta"),
    convWarning: document.getElementById("conv-warning"),
    filename: document.getElementById("input-filename"),
    pageSize: document.getElementById("select-page-size"),
    theme: document.getElementById("select-theme"),
    margin: document.getElementById("select-margin"),
    hf: document.getElementById("check-hf"),
    pages: document.getElementById("check-pages"),
    btnExport: document.getElementById("btn-export"),
    btnSpinner: document.getElementById("btn-spinner"),
    btnLabel: document.getElementById("btn-label"),
    statusMsg: document.getElementById("status-msg")
  };

  let activeTab = null;
  let isExporting = false;
  let canExport = false;
  let filenameTouched = false;
  let detectedTitle = "";

  function sanitizeFilename(raw) {
    let cleaned = String(raw ?? "")
      .replace(/\.pdf$/i, "")
      .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ")
      .replace(/^[.\s]+|[.\s]+$/g, "")
      .slice(0, 100)
      .replace(/[.\s]+$/g, "");
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)) {
      cleaned = `chatpdf-${cleaned}`;
    }
    return cleaned || `chatpdf-conversation-${new Date().toISOString().slice(0, 10)}`;
  }

  async function sweepExpiredSessionPayloads() {
    if (!chrome.storage || !chrome.storage.session) return;
    try {
      const all = await chrome.storage.session.get(null);
      const now = Date.now();
      const expired = Object.keys(all).filter((key) => {
        if (!key.startsWith(PAYLOAD_PREFIX)) return false;
        const entry = all[key];
        return !entry || typeof entry.createdAt !== "number" || now - entry.createdAt > PAYLOAD_TTL_MS;
      });
      if (expired.length > 0) {
        await chrome.storage.session.remove(expired);
      }
    } catch {
      // Non-fatal cleanup error
    }
  }

  function setBadge(state, label) {
    els.badge.setAttribute("data-state", state);
    els.badge.textContent = label;
  }

  function setStatus(kind, message) {
    if (!message) {
      els.statusMsg.hidden = true;
      els.statusMsg.textContent = "";
      els.statusMsg.removeAttribute("data-kind");
      return;
    }
    els.statusMsg.hidden = false;
    els.statusMsg.setAttribute("data-kind", kind);
    els.statusMsg.textContent = message;
  }

  function setControlsDisabled(disabled) {
    els.filename.disabled = disabled;
    els.pageSize.disabled = disabled;
    els.theme.disabled = disabled;
    els.margin.disabled = disabled;
    els.hf.disabled = disabled;
    els.pages.disabled = disabled;
  }

  function readSettingsFromUI() {
    return {
      pageSize: els.pageSize.value,
      margin: els.margin.value,
      theme: els.theme.value,
      includeHeaderFooter: els.hf.checked,
      includePageNumbers: els.pages.checked
    };
  }

  function applySettingsToUI(settings) {
    els.pageSize.value = settings.pageSize || DEFAULT_SETTINGS.pageSize;
    els.margin.value = settings.margin || DEFAULT_SETTINGS.margin;
    els.theme.value = settings.theme || DEFAULT_SETTINGS.theme;
    els.hf.checked = settings.includeHeaderFooter !== false;
    els.pages.checked = settings.includePageNumbers !== false;
  }

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY);
      if (stored && stored[SETTINGS_KEY]) {
        return { ...DEFAULT_SETTINGS, ...stored[SETTINGS_KEY] };
      }
    } catch {
      // Fall back to defaults cleanly
    }
    return { ...DEFAULT_SETTINGS };
  }

  async function saveSettings() {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: readSettingsFromUI() });
    } catch {
      // Non-fatal
    }
  }

  function sendTabMessage(tabId, message) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ __error: chrome.runtime.lastError.message || "NO_RECEIVER" });
          } else {
            resolve(response || null);
          }
        });
      } catch (err) {
        resolve({ __error: err && err.message ? err.message : "SEND_FAILED" });
      }
    });
  }

  async function ensureContentScripts(tabId) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["scripts/extractor.js", "scripts/content.js"]
    });
  }

  async function sendWithAutoInject(tabId, message) {
    let response = await sendTabMessage(tabId, message);
    if (response && response.__error) {
      await ensureContentScripts(tabId);
      response = await sendTabMessage(tabId, message);
    }
    return response;
  }

  function setExportBusy(busy, label) {
    isExporting = busy;
    els.btnSpinner.hidden = !busy;
    els.btnLabel.textContent = label || (busy ? "Exporting…" : "Export PDF");
    els.btnExport.disabled = busy || !canExport;
    setControlsDisabled(busy);
  }

  async function detectActiveConversation() {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tabs && tabs.length > 0 ? tabs[0] : null;
    } catch {
      activeTab = null;
    }

    if (!activeTab || typeof activeTab.id !== "number") {
      setBadge("unsupported", "Unavailable");
      els.convTitle.textContent = "No active tab found";
      els.convMeta.textContent = "Open a ChatGPT conversation tab and try again.";
      canExport = false;
      els.btnExport.disabled = true;
      return;
    }

    const tabUrl = activeTab.url || "";
    if (!SUPPORTED_URL_RE.test(tabUrl)) {
      setBadge("unsupported", "Not ChatGPT");
      els.convTitle.textContent = "No ChatGPT tab active";
      els.convMeta.textContent = "Open a conversation on chatgpt.com or chat.openai.com.";
      els.convWarning.hidden = true;
      canExport = false;
      els.btnExport.disabled = true;
      return;
    }

    let detection;
    try {
      detection = await sendWithAutoInject(activeTab.id, { type: "CHATPDF_DETECT" });
    } catch {
      setBadge("error", "Reload tab");
      els.convTitle.textContent = "Could not inspect this tab";
      els.convMeta.textContent = "Refresh the ChatGPT page and reopen ChatPDF.";
      canExport = false;
      els.btnExport.disabled = true;
      return;
    }

    if (!detection || detection.__error || !detection.ok) {
      setBadge("error", "Reload tab");
      els.convTitle.textContent = "Unable to connect to page";
      els.convMeta.textContent = (detection && detection.error) || "Refresh the ChatGPT tab and try again.";
      canExport = false;
      els.btnExport.disabled = true;
      return;
    }

    if (!detection.hasConversation) {
      setBadge("empty", "Empty");
      els.convTitle.textContent = "No conversation messages yet";
      els.convMeta.textContent = "Open an existing chat or send a message before exporting.";
      els.convWarning.hidden = true;
      canExport = false;
      els.btnExport.disabled = true;
      return;
    }

    detectedTitle = detection.title || "ChatGPT Conversation";
    els.convTitle.textContent = detectedTitle;
    const count = detection.messageCount || 0;
    els.convMeta.textContent = `${count} ${count === 1 ? "message" : "messages"} visible in current chat`;

    if (!filenameTouched) {
      els.filename.value = sanitizeFilename(detectedTitle);
    }

    if (detection.isStreaming) {
      setBadge("streaming", "Generating");
      els.convWarning.hidden = false;
      els.convWarning.textContent = "Response is still generating. Wait for it to finish if you want the complete reply.";
    } else {
      setBadge("ready", "Ready");
      els.convWarning.hidden = true;
    }

    canExport = true;
    els.btnExport.disabled = false;
  }

  function generatePayloadKey() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${PAYLOAD_PREFIX}${Date.now()}_${hex}`;
  }

  async function handleExport() {
    if (isExporting || !canExport || !activeTab) return;

    setStatus("", "");
    setExportBusy(true, "Extracting…");

    const settings = readSettingsFromUI();
    await saveSettings();

    let result;
    try {
      result = await sendWithAutoInject(activeTab.id, {
        type: "CHATPDF_EXTRACT",
        options: { scrollSweep: true }
      });
    } catch (err) {
      setExportBusy(false, "Export PDF");
      setStatus("error", err && err.message ? err.message : "Could not read the conversation. Refresh the tab and retry.");
      return;
    }

    if (!result || result.__error || !result.ok) {
      setExportBusy(false, "Export PDF");
      const msg =
        (result && result.error) ||
        "Could not extract messages from this page. Refresh ChatGPT and try again.";
      setStatus("error", msg);
      return;
    }

    const customFilename = sanitizeFilename(els.filename.value || result.title || detectedTitle);
    els.filename.value = customFilename;

    const payloadKey = generatePayloadKey();
    try {
      await sweepExpiredSessionPayloads();
      await chrome.storage.session.set({
        [payloadKey]: {
          payload: result,
          settings,
          filename: customFilename,
          createdAt: Date.now()
        }
      });
    } catch {
      setExportBusy(false, "Export PDF");
      setStatus(
        "error",
        "This conversation exceeds temporary browser memory (likely due to very large embedded images)."
      );
      return;
    }

    const hasWarnings = Array.isArray(result.warnings) && result.warnings.length > 0;
    const count =
      result.stats && typeof result.stats.totalMessages === "number"
        ? result.stats.totalMessages
        : Array.isArray(result.messages)
          ? result.messages.length
          : 0;
    setStatus(
      hasWarnings ? "warning" : "success",
      hasWarnings
        ? `Opened preview (${count} messages) with notes.`
        : `Opened print preview for ${count} ${count === 1 ? "message" : "messages"}.`
    );

    const viewerUrl = chrome.runtime.getURL(
      `pdf/viewer.html?key=${encodeURIComponent(payloadKey)}&autoprint=1`
    );

    try {
      await chrome.tabs.create({ url: viewerUrl, active: true });
    } catch {
      // Clean up session payload immediately if opening the tab fails
      await chrome.storage.session.remove(payloadKey).catch(() => {});
      setExportBusy(false, "Export PDF");
      setStatus("error", "Could not open the print preview tab. Please try again.");
      return;
    }

    setExportBusy(false, "Export PDF");
  }

  function bindEvents() {
    els.filename.addEventListener("input", () => {
      filenameTouched = true;
    });

    [els.pageSize, els.theme, els.margin, els.hf, els.pages].forEach((control) => {
      control.addEventListener("change", () => {
        saveSettings();
      });
    });

    els.btnExport.addEventListener("click", handleExport);
  }

  async function init() {
    bindEvents();
    const saved = await loadSettings();
    applySettingsToUI(saved);
    await detectActiveConversation();
  }

  init();
})();
