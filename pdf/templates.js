/**
 * ChatPDF — Document Template & Print CSS Builder
 *
 * Generates the semantic, print-first HTML document and dynamic @page
 * stylesheet from an extracted conversation payload and user settings.
 */
(function initChatPDFTemplates() {
  "use strict";

  const PAGE_SIZES = {
    a4: "A4 portrait",
    letter: "letter portrait"
  };

  const MARGIN_MM = {
    compact: 12,
    standard: 20,
    generous: 25
  };

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeCssString(text) {
    return String(text ?? "")
      .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .trim();
  }

  function sanitizeFilename(raw, fallbackDate) {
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
    if (cleaned) return cleaned;
    return `chatpdf-conversation-${fallbackDate || new Date().toISOString().slice(0, 10)}`;
  }

  function formatDisplayDate(iso) {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return String(iso || "");
    try {
      return new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric"
      }).format(date);
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  function formatFileDate(iso) {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 10);
    return date.toISOString().slice(0, 10);
  }

  function truncate(str, max) {
    const s = String(str ?? "").replace(/\s+/g, " ").trim();
    if (s.length <= max) return s;
    return s.slice(0, max - 1).trimEnd() + "…";
  }

  function buildPageStyle(settings, docTitle, formattedDate) {
    const size = settings && Object.hasOwn(PAGE_SIZES, settings.pageSize)
      ? PAGE_SIZES[settings.pageSize]
      : PAGE_SIZES.a4;
    const marginVal = settings && Object.hasOwn(MARGIN_MM, settings.margin)
      ? MARGIN_MM[settings.margin]
      : MARGIN_MM.standard;
    const headerTitle = escapeCssString(truncate(docTitle, 62));
    const dateText = escapeCssString(formattedDate);

    const showHF = settings.includeHeaderFooter !== false;
    const showPages = settings.includePageNumbers !== false;

    const topLeft = showHF ? `"${headerTitle}"` : "none";
    const topRight = "none";
    const bottomLeft = showHF ? `"${dateText}"` : "none";
    const bottomRight = showPages ? `counter(page) " / " counter(pages)` : "none";

    return `
      @page {
        size: ${size};
        margin: ${marginVal}mm;

        @top-left {
          content: ${topLeft};
          font-family: "Source Sans 3", "Segoe UI", system-ui, sans-serif;
          font-size: 7.5pt;
          font-weight: 400;
          color: #5D656A;
          vertical-align: bottom;
          padding-bottom: 5mm;
          white-space: nowrap;
        }

        @top-right {
          content: ${topRight};
          font-family: "Source Sans 3", "Segoe UI", system-ui, sans-serif;
          font-size: 7.5pt;
          font-weight: 600;
          letter-spacing: 0.04em;
          color: #5D656A;
          vertical-align: bottom;
          padding-bottom: 5mm;
          white-space: nowrap;
        }

        @bottom-left {
          content: ${bottomLeft};
          font-family: "Source Sans 3", "Segoe UI", system-ui, sans-serif;
          font-size: 7.5pt;
          color: #5D656A;
          vertical-align: top;
          padding-top: 5mm;
          white-space: nowrap;
        }

        @bottom-right {
          content: ${bottomRight};
          font-family: "JetBrains Mono", Consolas, monospace;
          font-size: 7.5pt;
          font-variant-numeric: tabular-nums;
          color: #5D656A;
          vertical-align: top;
          padding-top: 5mm;
          white-space: nowrap;
        }
      }

      @page :first {
        @top-left { content: none; }
        @top-right { content: none; }
      }
    `;
  }

  function renderDocument(payload, settings) {
    const title = (payload && payload.title ? String(payload.title) : "ChatGPT Conversation").trim();
    const displayDate = formatDisplayDate(payload && payload.exportedAt);
    const messages = Array.isArray(payload && payload.messages) ? payload.messages : [];
    const stats = (payload && payload.stats) || {};
    const warnings = Array.isArray(payload && payload.warnings) ? payload.warnings : [];

    const userCount = typeof stats.userCount === "number"
      ? stats.userCount
      : messages.filter((m) => m.role === "user").length;
    const assistantCount = typeof stats.assistantCount === "number"
      ? stats.assistantCount
      : messages.filter((m) => m.role === "assistant").length;
    const total = messages.length;

    const metaParts = [
      escapeHtml(displayDate),
      `${total} ${total === 1 ? "message" : "messages"}`,
      `${userCount} ${userCount === 1 ? "prompt" : "prompts"}`,
      `${assistantCount} ${assistantCount === 1 ? "reply" : "replies"}`
    ];

    const warningHtml = warnings.length > 0
      ? `<aside class="export-notes" role="note">
          <div class="export-notes-title">Export notes</div>
          <ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>
        </aside>`
      : "";

    const messagesHtml = messages
      .map((msg, idx) => {
        const isUser = msg.role === "user";
        const roleLabel = isUser ? "You" : "ChatGPT";
        const roleClass = isUser ? "msg-user" : "msg-assistant";
        const turnNum = idx + 1;

        return `
          <article class="msg ${roleClass}">
            <header class="msg-header">
              <span class="msg-role">${roleLabel}</span>
              <span class="msg-index" aria-label="Message ${turnNum}">${turnNum}</span>
            </header>
            <div class="msg-body">
              ${msg.html}
            </div>
          </article>
        `;
      })
      .join("\n");

    return `
      <header class="doc-masthead">
        <div class="doc-brand-row">
          <span class="doc-brand">Conversation</span>
          <span class="doc-date">${escapeHtml(displayDate)}</span>
        </div>
        <h1 class="doc-title">${escapeHtml(title)}</h1>
        <p class="doc-meta">${metaParts.slice(1).join('<span class="meta-sep">·</span>')}</p>
      </header>

      ${warningHtml}

      <section class="conversation" aria-label="Conversation transcript">
        ${messagesHtml}
      </section>
    `;
  }

  window.ChatPDFTemplates = {
    MARGIN_MM,
    sanitizeFilename,
    formatDisplayDate,
    formatFileDate,
    buildPageStyle,
    renderDocument
  };
})();
