/**
 * ChatPDF — PDF Preview & Print Controller
 *
 * Reads the transient in-memory payload from chrome.storage.session, deletes it
 * immediately after reading, renders the print-first document locally, applies
 * syntax highlighting, handles broken external images honestly, and invokes the
 * browser's native print-to-PDF engine.
 */
(function initChatPDFViewer() {
  "use strict";

  const DEFAULT_SETTINGS = {
    pageSize: "a4",
    margin: "standard",
    theme: "botanical",
    includeHeaderFooter: true,
    includePageNumbers: true
  };

  const SETTINGS_KEY = "chatpdf_settings";
  const IMAGE_WAIT_TIMEOUT_MS = 4000;

  const els = {
    body: document.body,
    pageStyle: document.getElementById("chatpdf-page-style"),
    summary: document.getElementById("summary"),
    filename: document.getElementById("opt-filename"),
    size: document.getElementById("opt-size"),
    margin: document.getElementById("opt-margin"),
    theme: document.getElementById("opt-theme"),
    hf: document.getElementById("opt-hf"),
    pages: document.getElementById("opt-pages"),
    btnPrint: document.getElementById("btn-print"),
    sheet: document.getElementById("sheet"),
    statePanel: document.getElementById("state-panel"),
    stateTitle: document.getElementById("state-title"),
    stateMessage: document.getElementById("state-message")
  };

  let currentPayload = null;
  let currentSettings = { ...DEFAULT_SETTINGS };
  let currentFilename = "";

  function showState(title, message) {
    els.sheet.hidden = true;
    els.statePanel.hidden = false;
    els.stateTitle.textContent = title;
    els.stateMessage.textContent = message;
    els.btnPrint.disabled = true;
  }

  function applySettingsToView() {
    els.body.setAttribute("data-theme", currentSettings.theme);
    els.sheet.setAttribute("data-size", currentSettings.pageSize);
    els.sheet.setAttribute("data-margin", currentSettings.margin);

    const docTitle = currentPayload ? currentPayload.title : "ChatPDF Document";
    const formattedDate = currentPayload
      ? window.ChatPDFTemplates.formatDisplayDate(currentPayload.exportedAt)
      : "";

    els.pageStyle.textContent = window.ChatPDFTemplates.buildPageStyle(
      currentSettings,
      docTitle,
      formattedDate
    );

    const fileDate = currentPayload
      ? window.ChatPDFTemplates.formatFileDate(currentPayload.exportedAt)
      : undefined;
    currentFilename = window.ChatPDFTemplates.sanitizeFilename(
      els.filename.value || docTitle,
      fileDate
    );
    document.title = currentFilename;
  }

  async function saveSettings() {
    if (!chrome || !chrome.storage || !chrome.storage.local) return;
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: currentSettings });
    } catch {
      // Non-fatal: continue with in-memory settings
    }
  }

  function bindControls() {
    els.size.addEventListener("change", () => {
      currentSettings.pageSize = els.size.value;
      applySettingsToView();
      saveSettings();
    });

    els.margin.addEventListener("change", () => {
      currentSettings.margin = els.margin.value;
      applySettingsToView();
      saveSettings();
    });

    els.theme.addEventListener("change", () => {
      currentSettings.theme = els.theme.value;
      applySettingsToView();
      saveSettings();
    });

    els.hf.addEventListener("change", () => {
      currentSettings.includeHeaderFooter = els.hf.checked;
      applySettingsToView();
      saveSettings();
    });

    els.pages.addEventListener("change", () => {
      currentSettings.includePageNumbers = els.pages.checked;
      applySettingsToView();
      saveSettings();
    });

    els.filename.addEventListener("input", () => {
      applySettingsToView();
    });

    els.btnPrint.addEventListener("click", () => {
      applySettingsToView();
      window.print();
    });
  }

  function syncControlsFromSettings() {
    els.size.value = currentSettings.pageSize;
    els.margin.value = currentSettings.margin;
    els.theme.value = currentSettings.theme;
    els.hf.checked = currentSettings.includeHeaderFooter !== false;
    els.pages.checked = currentSettings.includePageNumbers !== false;
  }

  function replaceBrokenImage(img) {
    const alt = (img.getAttribute("alt") || "Image").trim();
    const note = document.createElement("div");
    note.className = "img-broken-note";
    note.textContent = `Image could not be loaded for export: ${alt}`;
    const fig = img.closest("figure");
    if (fig) {
      fig.replaceWith(note);
    } else {
      img.replaceWith(note);
    }
  }

  function waitForImages(root, timeoutMs) {
    const imgs = Array.from(root.querySelectorAll("img"));
    if (imgs.length === 0) return Promise.resolve();

    const waitOne = (img) =>
      new Promise((resolve) => {
        if (img.complete) {
          if (img.naturalWidth === 0) replaceBrokenImage(img);
          resolve();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          img.removeEventListener("load", onLoad);
          img.removeEventListener("error", onErr);
          resolve();
        };
        const onLoad = () => finish();
        const onErr = () => {
          replaceBrokenImage(img);
          finish();
        };
        const timer = setTimeout(finish, timeoutMs);
        img.addEventListener("load", onLoad, { once: true });
        img.addEventListener("error", onErr, { once: true });
      });

    return Promise.all(imgs.map(waitOne));
  }

  const VALID_PAYLOAD_KEY_RE = /^chatpdf_export_\d+_[0-9a-f]{16}$/;

  function sanitizeSettings(raw) {
    const s = raw && typeof raw === "object" ? raw : {};
    return {
      pageSize: s.pageSize === "letter" ? "letter" : "a4",
      margin: ["compact", "standard", "generous"].includes(s.margin) ? s.margin : "standard",
      theme: ["botanical", "editorial", "minimal"].includes(s.theme) ? s.theme : "botanical",
      includeHeaderFooter: s.includeHeaderFooter !== false,
      includePageNumbers: s.includePageNumbers !== false
    };
  }

  async function loadPayloadFromSession(payloadKey) {
    if (typeof payloadKey !== "string" || !VALID_PAYLOAD_KEY_RE.test(payloadKey) || !chrome?.storage?.session) {
      return null;
    }
    try {
      const data = await chrome.storage.session.get(payloadKey);
      const entry = data ? data[payloadKey] : null;
      // Delete immediately from transient memory after reading
      await chrome.storage.session.remove(payloadKey);
      return entry && entry.payload ? entry : null;
    } catch {
      return null;
    }
  }

  async function renderAndPrepare(entry, autoprint) {
    currentPayload = entry.payload;
    currentSettings = sanitizeSettings(entry.settings);

    const fileDate = window.ChatPDFTemplates.formatFileDate(currentPayload.exportedAt);
    const initialFilename = window.ChatPDFTemplates.sanitizeFilename(
      entry.filename || currentPayload.title,
      fileDate
    );
    els.filename.value = initialFilename;
    syncControlsFromSettings();

    els.sheet.innerHTML = window.ChatPDFTemplates.renderDocument(currentPayload, currentSettings);
    window.ChatPDFHighlighter.highlightContainer(els.sheet);

    const count = Array.isArray(currentPayload.messages) ? currentPayload.messages.length : 0;
    els.summary.textContent = `${count} ${count === 1 ? "message" : "messages"}`;

    els.statePanel.hidden = true;
    els.sheet.hidden = false;
    applySettingsToView();

    // Wait for local fonts and embedded/external images before enabling/triggering print
    const fontWait = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    await Promise.allSettled([fontWait, waitForImages(els.sheet, IMAGE_WAIT_TIMEOUT_MS)]);

    els.btnPrint.disabled = false;

    if (autoprint) {
      // Remove autoprint query parameter so reloading doesn't reopen the print dialog unexpectedly
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("autoprint");
      cleanUrl.searchParams.delete("key");
      history.replaceState(null, "", cleanUrl.pathname);

      // Give Chromium one frame to finish layout after fonts/images settle
      requestAnimationFrame(() => {
        setTimeout(() => {
          applySettingsToView();
          window.print();
        }, 80);
      });
    }
  }

  async function bootstrap() {
    bindControls();

    const params = new URLSearchParams(location.search);
    const payloadKey = params.get("key");
    const autoprint = params.get("autoprint") === "1";

    if (!payloadKey) {
      els.summary.textContent = "No export loaded";
      showState(
        "No conversation loaded",
        "Open a ChatGPT conversation, click the ChatPDF toolbar icon, and select Export PDF."
      );
      return;
    }

    const entry = await loadPayloadFromSession(payloadKey);
    if (!entry) {
      els.summary.textContent = "Expired";
      showState(
        "This export session has expired",
        "For privacy, ChatPDF clears temporary conversation data immediately after opening. Return to your ChatGPT tab and export again."
      );
      return;
    }

    await renderAndPrepare(entry, autoprint);
  }

  bootstrap();
})();
