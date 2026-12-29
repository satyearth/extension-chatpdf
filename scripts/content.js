/**
 * ChatPDF — Content Script Message Bridge
 *
 * Responds to detection and extraction requests from the extension popup.
 * Runs exclusively on chatgpt.com and chat.openai.com.
 */
(function initChatPDFContentBridge() {
  "use strict";

  if (window.__CHATPDF_BRIDGE_INSTALLED__) {
    return;
  }
  window.__CHATPDF_BRIDGE_INSTALLED__ = true;

  const runtime = typeof browser !== "undefined" ? browser.runtime : chrome.runtime;

  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    const extractor = window.__CHATPDF_EXTRACTOR__;
    if (!extractor) {
      sendResponse({
        ok: false,
        code: "EXTRACTOR_MISSING",
        error: "ChatPDF extractor is not initialized on this tab. Refresh the page and try again."
      });
      return false;
    }

    if (message.type === "CHATPDF_DETECT") {
      try {
        sendResponse({ ok: true, ...extractor.detect() });
      } catch (err) {
        sendResponse({
          ok: false,
          code: "DETECT_ERROR",
          error: err && err.message ? err.message : "Failed to inspect the current page."
        });
      }
      return false;
    }

    if (message.type === "CHATPDF_EXTRACT") {
      extractor
        .extract(message.options || {})
        .then((result) => sendResponse(result))
        .catch((err) =>
          sendResponse({
            ok: false,
            code: "EXTRACT_ERROR",
            error: err && err.message ? err.message : "Failed to extract conversation messages."
          })
        );
      return true; // keep channel open for async scroll-sweep
    }

    return false;
  });
})();
