/**
 * ChatPDF — Local DOM Conversation Extractor
 *
 * Extracts the currently rendered ChatGPT conversation strictly from the
 * visible/scrollable DOM. Performs no external network requests and never
 * calls private backend APIs.
 *
 * Safe to inject more than once (idempotent global registration).
 */
(function initChatPDFExtractor() {
  "use strict";

  if (window.__CHATPDF_EXTRACTOR__ && window.__CHATPDF_EXTRACTOR__.version === 4) {
    return;
  }

  const MAX_INLINE_TOTAL_BYTES = 6 * 1024 * 1024; // Leave headroom under chrome.storage.session 10 MB limit
  const MAX_IMAGE_WIDTH_PX = 1400;
  const MAX_SCROLL_STEPS = 80;
  const SCROLL_SETTLE_MS = 110;
  const MAX_TOP_EXPAND_POLLS = 3;

  const SUPPORTED_HOST_RE = /^(?:chatgpt\.com|chat\.openai\.com)$/i;

  const MODERN_TURN_SEL =
    "[data-turn-key], [data-virtualized-turn], [data-turn-transcript], [data-content-search-turn-key], [data-transcript-key]";
  const LEGACY_TURN_SEL =
    'article[data-testid^="conversation-turn-"], section[data-testid^="conversation-turn-"], [data-testid^="conversation-turn-"], [data-testid="conversation-turn"]';
  const ROLE_NODE_SEL =
    '[data-conversation-role], [data-message-author-role], [data-message-role], [data-turn="user"], [data-turn="assistant"]';
  const MESSAGE_CONTAINER_SEL =
    "[data-chatgpt-assistant-response], [data-final-response], [data-turn-response], [data-transcript-key], [data-user-message-bubble], [data-message-content]";
  const LEGACY_FALLBACK_SEL = "[data-turn-id], .agent-turn, .user-turn";
  const USER_BUBBLE_SEL = "[data-user-message-bubble]";
  const RICH_MEDIA_SEL =
    "img, svg, math, .katex, table, pre, [data-code-block], canvas, video, audio, iframe";

  const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "BUTTON", "NAV",
    "FORM", "TEXTAREA", "SELECT", "OPTION", "FOOTER", "META", "LINK"
  ]);

  const MATHML_ALLOWED_TAGS = new Set([
    "math", "mrow", "mi", "mn", "mo", "ms", "mtext", "mspace",
    "mfrac", "msqrt", "mroot", "msup", "msub", "msubsup",
    "mover", "munder", "munderover", "mtable", "mtr", "mtd",
    "mstyle", "mpadded", "mphantom", "mfenced", "menclose",
    "semantics", "mprescripts", "none", "mmultiscripts"
  ]);

  const MATHML_ALLOWED_ATTRS = new Set([
    "display", "mathvariant", "mathsize", "stretchy", "symmetric",
    "lspace", "rspace", "linethickness", "columnalign", "rowalign",
    "columnspacing", "rowspacing", "columnspan", "rowspan",
    "fence", "separator", "accent", "accentunder", "displaystyle",
    "scriptlevel", "open", "close", "separators", "notation", "width",
    "height", "depth", "minsize", "maxsize"
  ]);

  const NUMERIC_CELL_RE =
    /^[\s+\-−–—₹$€£¥]*\d[\d,.\s]*(?:%|‰|x|×|ms|ns|µs|s|min|hr|h|cm|mm|m|km|kg|g|mg|µg|B|KB|MB|GB|TB|°C|°F|K|pt|px|em|rem|Hz|kHz|MHz|GHz)?\s*$/i;

  const LANG_CLEAN_NOISE_RE =
    /\b(copy code|copied!?|copy|run code|run|edit|wrap|unwrap|collapse|expand|download|preview|code)\b/gi;

  const AVATAR_ALT_RE = /^(user|chatgpt|openai|assistant|avatar|profile|model icon|icon)$/i;

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function escapeAttr(val) {
    return escapeHtml(val).replace(/`/g, "&#96;");
  }

  function safeUrl(raw, allowDataImage = false) {
    if (!raw || typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (allowDataImage && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed, location.href);
      if (ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) {
        return parsed.href;
      }
      if (allowDataImage && parsed.protocol === "blob:") {
        return parsed.href;
      }
    } catch {
      return "";
    }
    return "";
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function isSupportedHost() {
    return SUPPORTED_HOST_RE.test(location.hostname);
  }

  function isHiddenChrome(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute("hidden")) return true;
    const cls = typeof el.className === "string" ? el.className : "";
    if (/\b(sr-only|visually-hidden)\b/.test(cls)) return true;
    const role = el.getAttribute("role");
    if (role === "button" || role === "toolbar" || role === "menu" || role === "menubar") {
      return true;
    }
    if (el.hasAttribute("data-code-block-controls") || el.hasAttribute("data-chatgpt-copy-code")) {
      return true;
    }
    if (el.getAttribute("data-testid") && /action|copy|feedback|thumb|toolbar|voice|edit/i.test(el.getAttribute("data-testid"))) {
      return true;
    }
    return false;
  }

  function isStreamingActive() {
    const root = getSearchRoot();
    return Boolean(
      root.querySelector(
        'button[data-testid="stop-button"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i], .result-streaming, [data-is-streaming="true"], [data-d-stream-run="true"], [data-d-stream-run="streaming"], [data-d-stream-run="active"]'
      ) ||
      document.querySelector(
        'button[data-testid="stop-button"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i]'
      )
    );
  }

  function getSearchRoot() {
    const shells = Array.from(document.querySelectorAll("[data-app-shell-active-page]"));
    for (const shell of shells) {
      const val = (shell.getAttribute("data-app-shell-active-page") || "").trim().toLowerCase();
      if (val === "false" || val === "0") continue;
      if (
        shell.querySelector(MODERN_TURN_SEL) ||
        shell.querySelector(LEGACY_TURN_SEL) ||
        shell.querySelector(ROLE_NODE_SEL)
      ) {
        return shell;
      }
    }
    return document;
  }

  function getCleanVisibleText(el, stopAfterChars = 0) {
    if (!el) return "";
    let out = "";
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 1) {
          if (SKIP_TAGS.has(node.tagName.toUpperCase()) || isHiddenChrome(node)) {
            return NodeFilter.FILTER_REJECT;
          }
          if (node.getAttribute("aria-hidden") === "true" && !node.classList?.contains("katex-html")) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let cur;
    while ((cur = walker.nextNode())) {
      const val = (cur.nodeValue || "").trim();
      if (!val) continue;
      out += (out ? " " : "") + val;
      if (stopAfterChars > 0 && out.length >= stopAfterChars) {
        break;
      }
    }
    return out.replace(/\s+/g, " ").trim();
  }

  function hasVisibleMessageContent(el) {
    if (!el || el.nodeType !== 1) return false;
    if (getCleanVisibleText(el, 1).length > 0) return true;
    const media = el.querySelectorAll(RICH_MEDIA_SEL);
    for (const m of media) {
      if (m.closest("[hidden], .sr-only, .visually-hidden, [aria-hidden='true'], [data-code-block-controls], [data-chatgpt-copy-code], button")) {
        continue;
      }
      if (m.tagName === "IMG" && isLikelyUiAvatar(m)) continue;
      if (m.tagName === "SVG") {
        const rect = m.getBoundingClientRect ? m.getBoundingClientRect() : { width: 0, height: 0 };
        const w = rect.width || parseFloat(m.getAttribute("width") || "0");
        const h = rect.height || parseFloat(m.getAttribute("height") || "0");
        if (w < 80 || h < 50) continue;
      }
      return true;
    }
    return false;
  }

  function filterOutermost(elements, selector) {
    return elements.filter((el) => !el.parentElement?.closest(selector));
  }

  function getOutermostRoleNodes(containerEl) {
    const inside = Array.from(containerEl.querySelectorAll(ROLE_NODE_SEL));
    return inside.filter((el) => {
      let cur = el.parentElement;
      while (cur && cur !== containerEl) {
        if (cur.matches && cur.matches(ROLE_NODE_SEL)) {
          return false;
        }
        cur = cur.parentElement;
      }
      return true;
    });
  }

  function getTurnKey(el) {
    if (!el || !el.getAttribute) return null;
    const attrs = [
      "data-turn-key",
      "data-content-search-turn-key",
      "data-transcript-key",
      "data-turn-id",
      "data-virtualized-turn"
    ];
    for (const attr of attrs) {
      const val = el.getAttribute(attr);
      if (val && val !== "true" && val !== "false" && val !== "1" && val !== "0") {
        return val;
      }
    }
    return null;
  }

  function isRoleLabelNode(el) {
    if (!el || el.nodeType !== 1) return false;
    // Screen-reader headings (e.g. <h4 data-conversation-role="user" class="sr-only">You said:</h4>)
    // mark role identity but do NOT wrap the actual message content.
    if (/^H[1-6]$/.test(el.tagName)) return true;
    if (isHiddenChrome(el)) return true;
    return false;
  }

  function resolveMessageTarget(roleNode, boundaryEl) {
    const role = inferRole(roleNode);
    if (!isRoleLabelNode(roleNode)) {
      return { container: roleNode, roleNode, role };
    }

    const limit = boundaryEl && boundaryEl !== document ? boundaryEl : document.body;
    let firstSemanticWrapper = null;
    let firstVisibleWrapper = null;
    let cur = roleNode.parentElement;

    while (cur && cur !== limit && cur !== document.body && cur !== document.documentElement) {
      // Never climb past a wrapper that contains more than one distinct role label node
      const roleNodesInside = getOutermostRoleNodes(cur);
      if (roleNodesInside.length > 1) {
        break;
      }

      const isSemantic = cur.matches && cur.matches(MESSAGE_CONTAINER_SEL);
      const hasVisible = hasVisibleMessageContent(cur);

      if (isSemantic && !firstSemanticWrapper) {
        firstSemanticWrapper = cur;
      }
      if (hasVisible && !firstVisibleWrapper) {
        firstVisibleWrapper = cur;
      }
      if (isSemantic && hasVisible) {
        return { container: cur, roleNode, role };
      }

      cur = cur.parentElement;
    }

    return {
      container: firstVisibleWrapper || firstSemanticWrapper || roleNode,
      roleNode,
      role
    };
  }

  function getMessageLevelId(container, roleNode) {
    const attrs = ["data-message-id", "data-chatgpt-search-unit-key"];
    for (const attr of attrs) {
      const fromContainer = container && container.getAttribute ? container.getAttribute(attr) : null;
      if (fromContainer) return fromContainer;
      const fromRole = roleNode && roleNode.getAttribute ? roleNode.getAttribute(attr) : null;
      if (fromRole) return fromRole;
    }
    return null;
  }

  function getTranscriptKey(container, roleNode) {
    const direct =
      (container && container.getAttribute ? container.getAttribute("data-transcript-key") : null) ||
      (roleNode && roleNode.getAttribute ? roleNode.getAttribute("data-transcript-key") : null);
    if (direct) return direct;
    const anc = container && container.closest ? container.closest("[data-transcript-key]") : null;
    return anc ? anc.getAttribute("data-transcript-key") : null;
  }

  function extractTitle(messages) {
    // 1. Active sidebar conversation link
    const activeSelectors = [
      'nav a[aria-current="page"]',
      'nav a[data-active="true"]',
      'nav li[data-active="true"] a',
      'aside a[aria-current="page"]'
    ];
    for (const sel of activeSelectors) {
      const node = document.querySelector(sel);
      const text = node ? node.textContent.replace(/\s+/g, " ").trim() : "";
      if (text && !/^chatgpt$/i.test(text) && !/^new chat$/i.test(text)) {
        return text.slice(0, 140);
      }
    }

    // 2. Document title cleaned of brand suffix
    const rawDocTitle = (document.title || "").trim();
    const cleaned = rawDocTitle
      .replace(/\s*[-–|·]\s*ChatGPT\s*$/i, "")
      .replace(/^ChatGPT\s*[-–|·]\s*/i, "")
      .trim();
    if (cleaned && !/^chatgpt$/i.test(cleaned) && !/^new chat$/i.test(cleaned)) {
      return cleaned.slice(0, 140);
    }

    // 3. First user message excerpt
    if (Array.isArray(messages)) {
      const firstUser = messages.find((m) => m.role === "user" && m.textLength > 0);
      if (firstUser && firstUser.snippet) {
        return firstUser.snippet.slice(0, 72) + (firstUser.snippet.length > 72 ? "…" : "");
      }
    }

    // 4. First visible user prompt in DOM (for detect() before full extract)
    const root = getSearchRoot();
    const firstBubble = root.querySelector(USER_BUBBLE_SEL);
    if (firstBubble) {
      const txt = getCleanVisibleText(firstBubble, 120);
      if (txt) {
        return txt.slice(0, 72) + (txt.length > 72 ? "…" : "");
      }
    }
    const firstUserRole = root.querySelector(
      '[data-conversation-role="user"], [data-message-author-role="user"], [data-message-role="user"], [data-turn="user"]'
    );
    if (firstUserRole) {
      const resolved = resolveMessageTarget(firstUserRole, root);
      const txt = getCleanVisibleText(resolved.container, 120);
      if (txt) {
        return txt.slice(0, 72) + (txt.length > 72 ? "…" : "");
      }
    }

    return "ChatGPT Conversation";
  }

  function parseTurnIndex(el) {
    if (!el) return null;
    const testId = el.getAttribute && el.getAttribute("data-testid");
    if (testId) {
      const m = testId.match(/conversation-turn-(\d+)/i);
      if (m) return parseInt(m[1], 10);
    }
    return null;
  }

  function findTurnContainers(rootOverride) {
    const root = rootOverride || getSearchRoot();

    // 1. Modern 2026 ChatGPT turn containers (data-turn-key, data-virtualized-turn, data-turn-transcript, etc.)
    const modernTurns = filterOutermost(Array.from(root.querySelectorAll(MODERN_TURN_SEL)), MODERN_TURN_SEL);
    if (modernTurns.length > 0) {
      const totalRoles = root.querySelectorAll(ROLE_NODE_SEL).length;
      const rolesInsideTurns = modernTurns.some((t) => t.matches(ROLE_NODE_SEL) || t.querySelector(ROLE_NODE_SEL));
      if (totalRoles === 0 || rolesInsideTurns) {
        return { mode: "turns", elements: modernTurns };
      }
    }

    // 2. Classic conversation-turn-N containers
    const legacyTurns = filterOutermost(Array.from(root.querySelectorAll(LEGACY_TURN_SEL)), LEGACY_TURN_SEL);
    if (legacyTurns.length > 0) {
      return { mode: "turns", elements: legacyTurns };
    }

    // 3. Direct role-level message nodes (data-conversation-role, data-message-author-role, data-message-role, data-turn)
    const roleNodes = filterOutermost(Array.from(root.querySelectorAll(ROLE_NODE_SEL)), ROLE_NODE_SEL);
    if (roleNodes.length > 0) {
      return { mode: "messages", elements: roleNodes };
    }

    // 4. User message bubbles alone (fallback if role attributes vanish completely)
    const userBubbles = filterOutermost(Array.from(root.querySelectorAll(USER_BUBBLE_SEL)), USER_BUBBLE_SEL);
    if (userBubbles.length > 0) {
      return { mode: "messages", elements: userBubbles };
    }

    // 5. Legacy wrappers
    const oldTurns = filterOutermost(Array.from(root.querySelectorAll(LEGACY_FALLBACK_SEL)), LEGACY_FALLBACK_SEL);
    if (oldTurns.length > 0) {
      return { mode: "legacy", elements: oldTurns };
    }

    return { mode: "none", elements: [] };
  }

  function normalizeRoleValue(raw) {
    if (!raw) return null;
    const r = String(raw).trim().toLowerCase();
    if (r === "user" || r === "human") return "user";
    if (r === "assistant" || r === "model" || r === "chatgpt") return "assistant";
    if (r === "system" || r === "tool") return r;
    return null;
  }

  function inferRole(el) {
    const roleAttrs = [
      "data-conversation-role",
      "data-message-author-role",
      "data-message-role",
      "data-turn"
    ];
    for (const attr of roleAttrs) {
      const normalized = normalizeRoleValue(el.getAttribute && el.getAttribute(attr));
      if (normalized) return normalized;
    }

    const searchUnit = el.getAttribute && el.getAttribute("data-chatgpt-search-unit-key");
    if (searchUnit) {
      if (/(?:^|:)user(?::|$)/i.test(searchUnit)) return "user";
      if (/(?:^|:)(?:assistant|model)(?::|$)/i.test(searchUnit)) return "assistant";
    }

    if (el.matches && el.matches(USER_BUBBLE_SEL)) return "user";

    const cls = typeof el.className === "string" ? el.className : "";
    if (/\buser-turn\b/i.test(cls)) return "user";
    if (/\bagent-turn\b/i.test(cls)) return "assistant";

    const childRole = el.querySelector && el.querySelector(ROLE_NODE_SEL);
    if (childRole) {
      for (const attr of roleAttrs) {
        const normalized = normalizeRoleValue(childRole.getAttribute(attr));
        if (normalized) return normalized;
      }
    }

    if (
      el.querySelector &&
      el.querySelector(USER_BUBBLE_SEL) &&
      !el.querySelector("[data-markdown-copy], [data-d-text-flow], .markdown, .prose")
    ) {
      return "user";
    }

    const srHeading = el.querySelector && el.querySelector("h5.sr-only, h6.sr-only, .sr-only");
    if (srHeading) {
      const t = srHeading.textContent.trim().toLowerCase();
      if (t.startsWith("you said")) return "user";
      if (t.startsWith("chatgpt said")) return "assistant";
    }
    return "assistant";
  }

  function findScrollContainer(sampleEl) {
    let cur = sampleEl;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === "auto" || oy === "scroll" || oy === "overlay") && cur.scrollHeight > cur.clientHeight + 40) {
        return cur;
      }
      cur = cur.parentElement;
    }
    const sc = document.scrollingElement || document.documentElement;
    return sc && sc.scrollHeight > sc.clientHeight + 40 ? sc : null;
  }

  function normalizeLanguage(raw) {
    if (!raw) return "";
    let cleaned = String(raw)
      .replace(LANG_CLEAN_NOISE_RE, "")
      .replace(/[^\w+#.-]/g, " ")
      .trim();
    if (!cleaned) return "";
    cleaned = cleaned.split(/\s+/)[0].toLowerCase();
    const aliases = {
      js: "javascript",
      ts: "typescript",
      py: "python",
      sh: "bash",
      shell: "bash",
      zsh: "bash",
      yml: "yaml",
      md: "markdown",
      plaintext: "text",
      txt: "text",
      "c++": "cpp",
      "c#": "csharp",
      rs: "rust",
      rb: "ruby",
      kt: "kotlin",
      ps1: "powershell"
    };
    return aliases[cleaned] || cleaned;
  }

  function extractCodeLanguage(preEl, codeEl) {
    if (codeEl && typeof codeEl.className === "string") {
      const m = codeEl.className.match(/(?:^|\s)language-([\w+#.-]+)/i);
      if (m) return normalizeLanguage(m[1]);
    }
    if (preEl && typeof preEl.className === "string") {
      const m = preEl.className.match(/(?:^|\s)language-([\w+#.-]+)/i);
      if (m) return normalizeLanguage(m[1]);
    }

    // Check enclosing modern [data-code-block] wrapper attributes and control bar
    const codeWrapper = preEl ? preEl.closest("[data-code-block]") : (codeEl ? codeEl.closest("[data-code-block]") : null);
    if (codeWrapper) {
      const explicitLang = codeWrapper.getAttribute("data-language") || codeWrapper.getAttribute("data-lang");
      if (explicitLang) return normalizeLanguage(explicitLang);
      const controls = codeWrapper.querySelector("[data-code-block-controls]");
      if (controls) {
        const txt = controls.textContent.replace(LANG_CLEAN_NOISE_RE, "").trim();
        if (txt && txt.length <= 24) {
          return normalizeLanguage(txt);
        }
      }
      const wrapperLang = codeWrapper.getAttribute("data-code-block");
      if (wrapperLang && !/^(true|false|1|0)$/i.test(wrapperLang.trim()) && wrapperLang.trim().length <= 24) {
        return normalizeLanguage(wrapperLang);
      }
    }

    // ChatGPT places a header bar inside <pre> above the <code> container
    if (preEl) {
      const directChildren = Array.from(preEl.children);
      for (const child of directChildren) {
        if (child.contains(codeEl)) break;
        const txt = child.textContent.replace(LANG_CLEAN_NOISE_RE, "").trim();
        if (txt && txt.length <= 24) {
          return normalizeLanguage(txt);
        }
      }
      // Also inspect the first non-button header row inside the first child wrapper
      const firstHeader = preEl.querySelector(':scope > div > div:first-child');
      if (firstHeader && !firstHeader.contains(codeEl)) {
        const txt = firstHeader.textContent.replace(LANG_CLEAN_NOISE_RE, "").trim();
        if (txt && txt.length <= 24) {
          return normalizeLanguage(txt);
        }
      }
      const prev = preEl.previousElementSibling;
      if (prev && prev.tagName === "DIV" && prev.querySelector("button")) {
        const txt = prev.textContent.replace(LANG_CLEAN_NOISE_RE, "").trim();
        if (txt && txt.length <= 24) {
          return normalizeLanguage(txt);
        }
      }
    }
    return "";
  }

  function serializeMathML(node) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return escapeHtml(node.nodeValue || "");
    }
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toLowerCase();
    // Skip annotation tags that duplicate visible equations as raw TeX
    if (tag === "annotation" || tag === "annotation-xml") {
      return "";
    }
    if (!MATHML_ALLOWED_TAGS.has(tag)) {
      return Array.from(node.childNodes).map(serializeMathML).join("");
    }
    let attrs = "";
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (MATHML_ALLOWED_ATTRS.has(name)) {
        attrs += ` ${name}="${escapeAttr(attr.value)}"`;
      }
    }
    const inner = Array.from(node.childNodes).map(serializeMathML).join("");
    return `<${tag}${attrs}>${inner}</${tag}>`;
  }

  function extractKatex(el, isBlock, ctx) {
    ctx.mathCount += 1;
    const mathEl = el.querySelector(".katex-mathml math, math");
    const texAnno = el.querySelector('annotation[encoding="application/x-tex"], annotation');
    const tex = texAnno ? texAnno.textContent.trim() : "";

    if (mathEl) {
      const mml = serializeMathML(mathEl);
      if (mml) {
        const texAttr = tex ? ` data-tex="${escapeAttr(tex)}"` : "";
        return isBlock
          ? `<div class="math-block"${texAttr}>${mml}</div>`
          : `<span class="math-inline"${texAttr}>${mml}</span>`;
      }
    }

    if (tex) {
      ctx.warnings.add("Some mathematical equations fell back to LaTeX source text.");
      return isBlock
        ? `<div class="math-block math-fallback"><code>${escapeHtml(tex)}</code></div>`
        : `<code class="math-inline math-fallback">${escapeHtml(tex)}</code>`;
    }

    const fallbackText = el.textContent.replace(/\s+/g, " ").trim();
    if (!fallbackText) return "";
    return isBlock
      ? `<div class="math-block math-fallback">${escapeHtml(fallbackText)}</div>`
      : `<span class="math-inline math-fallback">${escapeHtml(fallbackText)}</span>`;
  }

  function tryConvertImageToDataUrl(imgEl, ctx) {
    if (!imgEl || !imgEl.complete || imgEl.naturalWidth === 0 || imgEl.naturalHeight === 0) {
      return null;
    }
    if (ctx.inlinedBytes >= MAX_INLINE_TOTAL_BYTES) {
      return null;
    }
    try {
      const natW = imgEl.naturalWidth;
      const natH = imgEl.naturalHeight;
      const scale = natW > MAX_IMAGE_WIDTH_PX ? MAX_IMAGE_WIDTH_PX / natW : 1;
      const targetW = Math.max(1, Math.round(natW * scale));
      const targetH = Math.max(1, Math.round(natH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const c2d = canvas.getContext("2d");
      if (!c2d) return null;

      // Use PNG for small/line-art graphics, JPEG for larger photographs (white matte avoids black alpha)
      let dataUrl = "";
      if (targetW * targetH <= 420000) {
        c2d.drawImage(imgEl, 0, 0, targetW, targetH);
        dataUrl = canvas.toDataURL("image/png");
      } else {
        c2d.fillStyle = "#FFFFFF";
        c2d.fillRect(0, 0, targetW, targetH);
        c2d.drawImage(imgEl, 0, 0, targetW, targetH);
        dataUrl = canvas.toDataURL("image/jpeg", 0.86);
      }

      if (!dataUrl || dataUrl === "data:,") return null;
      if (ctx.inlinedBytes + dataUrl.length > MAX_INLINE_TOTAL_BYTES) {
        ctx.warnings.add(
          "Some large images remained as external URLs to stay within the browser's temporary memory limit."
        );
        return null;
      }
      ctx.inlinedBytes += dataUrl.length;
      return dataUrl;
    } catch {
      // Cross-origin tainted canvas: keep original URL cleanly without throwing
      return null;
    }
  }

  function isLikelyUiAvatar(imgEl) {
    const alt = (imgEl.getAttribute("alt") || "").trim();
    const w = imgEl.naturalWidth || imgEl.width || 0;
    const h = imgEl.naturalHeight || imgEl.height || 0;
    const rect = imgEl.getBoundingClientRect ? imgEl.getBoundingClientRect() : { width: w, height: h };
    const visW = rect.width || w;
    const visH = rect.height || h;
    if ((visW > 0 && visW <= 36 && visH > 0 && visH <= 36) && (AVATAR_ALT_RE.test(alt) || !alt)) {
      return true;
    }
    if (AVATAR_ALT_RE.test(alt) && visW <= 48 && visH <= 48) {
      return true;
    }
    const cls = typeof imgEl.className === "string" ? imgEl.className : "";
    if (/\bavatar\b/i.test(cls) && visW <= 56) {
      return true;
    }
    return false;
  }

  const SVG_ALLOWED_TAGS = new Set([
    "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline",
    "polygon", "text", "tspan", "defs", "lineargradient", "radialgradient",
    "stop", "clippath", "mask", "pattern", "marker", "use", "symbol",
    "title", "desc"
  ]);

  const SVG_ALLOWED_ATTRS = new Set([
    "viewbox", "width", "height", "x", "y", "x1", "y1", "x2", "y2",
    "cx", "cy", "r", "rx", "ry", "d", "points", "transform",
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width",
    "stroke-opacity", "stroke-linecap", "stroke-linejoin",
    "stroke-dasharray", "stroke-dashoffset", "stroke-miterlimit",
    "opacity", "font-family", "font-size", "font-weight", "font-style",
    "text-anchor", "dominant-baseline", "dx", "dy", "offset",
    "stop-color", "stop-opacity", "gradientunits", "gradienttransform",
    "spreadmethod", "patternunits", "clippathunits", "maskunits",
    "clip-path", "clip-rule", "mask", "marker-start", "marker-mid",
    "marker-end", "markerwidth", "markerheight", "refx", "refy",
    "orient", "preserveaspectratio", "xmlns", "xmlns:xlink",
    "href", "xlink:href", "role", "aria-label"
  ]);

  const SVG_URL_REF_ATTRS = new Set([
    "fill", "stroke", "clip-path", "mask", "marker-start", "marker-mid", "marker-end"
  ]);

  const SVG_CANONICAL_ATTR = {
    viewbox: "viewBox",
    gradientunits: "gradientUnits",
    gradienttransform: "gradientTransform",
    spreadmethod: "spreadMethod",
    patternunits: "patternUnits",
    clippathunits: "clipPathUnits",
    maskunits: "maskUnits",
    markerwidth: "markerWidth",
    markerheight: "markerHeight",
    refx: "refX",
    refy: "refY",
    preserveaspectratio: "preserveAspectRatio"
  };

  function sanitizeSvgNode(node, idMap) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return escapeHtml(node.nodeValue || "");
    }
    if (node.nodeType !== 1) return "";
    const tag = (node.localName || node.tagName || "").toLowerCase();
    if (!SVG_ALLOWED_TAGS.has(tag)) {
      return "";
    }

    const attrs = [];
    const rawId = node.getAttribute("id");
    if (rawId && idMap.has(rawId)) {
      attrs.push(`id="${escapeAttr(idMap.get(rawId))}"`);
    }

    for (const attr of Array.from(node.attributes)) {
      const lower = attr.name.toLowerCase();
      if (lower === "id" || lower === "style" || lower.startsWith("on")) continue;
      if (!SVG_ALLOWED_ATTRS.has(lower)) continue;

      let val = attr.value.trim();
      if (lower === "href" || lower === "xlink:href") {
        // Strip control chars/whitespace before checking scheme
        const compact = val.replace(/[\u0000-\u0020]+/g, "");
        if (compact.startsWith("#")) {
          const frag = compact.slice(1);
          if (!/^[\w.-]+$/.test(frag)) continue;
          val = "#" + (idMap.get(frag) || frag);
        } else if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(compact)) {
          val = compact;
        } else {
          continue;
        }
      } else if (SVG_URL_REF_ATTRS.has(lower) && /url\s*\(/i.test(val)) {
        const m = val.match(/^\s*url\(\s*['"]?#([\w.-]+)['"]?\s*\)\s*$/i);
        if (!m) continue;
        val = `url(#${idMap.get(m[1]) || m[1]})`;
      }

      const outName = SVG_CANONICAL_ATTR[lower] || lower;
      attrs.push(`${outName}="${escapeAttr(val)}"`);
    }

    const tagOut = tag === "lineargradient" ? "linearGradient"
      : tag === "radialgradient" ? "radialGradient"
      : tag === "clippath" ? "clipPath"
      : tag;

    if (tag === "title" || tag === "desc") {
      return `<${tagOut}>${escapeHtml(node.textContent || "")}</${tagOut}>`;
    }

    const inner = Array.from(node.childNodes).map((c) => sanitizeSvgNode(c, idMap)).join("");
    return `<${tagOut}${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</${tagOut}>`;
  }

  let svgIdCounter = 0;

  function sanitizeSvg(svgEl) {
    // Prefix internal SVG ids so embedded diagrams cannot collide with viewer element ids
    const idPrefix = `chatpdf-svg-${++svgIdCounter}-`;
    const idMap = new Map();
    svgEl.querySelectorAll("[id]").forEach((node) => {
      const id = node.getAttribute("id");
      if (id && /^[\w.-]+$/.test(id) && !idMap.has(id)) {
        idMap.set(id, idPrefix + id);
      }
    });
    return sanitizeSvgNode(svgEl, idMap);
  }

  function detectNumericColumns(tableEl) {
    const numCols = new Set();
    const bodyRows = Array.from(
      tableEl.querySelectorAll(":scope > tbody > tr, :scope > tr")
    ).filter((tr) => tr.querySelector("td"));
    if (bodyRows.length === 0) return numCols;

    // Skip numeric alignment inference for tables with spanning cells that shift column indices
    const hasColspan = Array.from(tableEl.querySelectorAll("th, td")).some(
      (c) => parseInt(c.getAttribute("colspan") || "1", 10) > 1
    );
    if (hasColspan) return numCols;

    const colCount = Math.max(...bodyRows.map((tr) => tr.children.length));
    for (let c = 0; c < colCount; c += 1) {
      let nonEmpty = 0;
      let numeric = 0;
      for (const tr of bodyRows) {
        const cell = tr.children[c];
        if (!cell) continue;
        const txt = cell.textContent.trim();
        if (!txt) continue;
        nonEmpty += 1;
        if (NUMERIC_CELL_RE.test(txt) || txt === "—" || txt === "–" || txt === "-") {
          numeric += 1;
        }
      }
      if (nonEmpty > 0 && numeric / nonEmpty >= 0.7) {
        numCols.add(c);
      }
    }
    return numCols;
  }

  function serializeTable(tableEl, ctx) {
    ctx.tableCount += 1;
    const numCols = detectNumericColumns(tableEl);
    const hasColspan = Array.from(tableEl.querySelectorAll("th, td")).some(
      (c) => parseInt(c.getAttribute("colspan") || "1", 10) > 1
    );

    const parts = ['<div class="table-wrap"><table>'];

    const caption = tableEl.querySelector(":scope > caption");
    if (caption) {
      parts.push(`<caption>${serializeChildren(caption, ctx)}</caption>`);
    }

    function renderRow(tr, isHeaderRow) {
      const cells = Array.from(tr.children).filter((c) => c.tagName === "TH" || c.tagName === "TD");
      if (cells.length === 0) return "";
      const cellHtml = cells
        .map((cell, idx) => {
          const tag = isHeaderRow || cell.tagName === "TH" ? "th" : "td";
          const attrs = [];
          const colspan = parseInt(cell.getAttribute("colspan") || "1", 10);
          const rowspan = parseInt(cell.getAttribute("rowspan") || "1", 10);
          if (colspan > 1) attrs.push(`colspan="${colspan}"`);
          if (rowspan > 1) attrs.push(`rowspan="${rowspan}"`);

          const alignAttr = (cell.getAttribute("align") || cell.style?.textAlign || "").toLowerCase();
          const classes = [];
          if (alignAttr === "right" || (!alignAttr && !hasColspan && numCols.has(idx))) {
            classes.push("num");
          } else if (alignAttr === "center") {
            classes.push("center");
          }
          if (classes.length) attrs.push(`class="${classes.join(" ")}"`);

          const inner = serializeChildren(cell, ctx).trim();
          return `<${tag}${attrs.length ? " " + attrs.join(" ") : ""}>${inner}</${tag}>`;
        })
        .join("");
      return `<tr>${cellHtml}</tr>`;
    }

    const thead = tableEl.querySelector(":scope > thead");
    const tbody = tableEl.querySelector(":scope > tbody");
    const tfoot = tableEl.querySelector(":scope > tfoot");

    if (thead) {
      const rows = Array.from(thead.querySelectorAll(":scope > tr")).map((tr) => renderRow(tr, true)).join("");
      if (rows) parts.push(`<thead>${rows}</thead>`);
    }

    const directRows = Array.from(tableEl.querySelectorAll(":scope > tr"));
    const bodyRows = tbody ? Array.from(tbody.querySelectorAll(":scope > tr")) : directRows;

    if (!thead && bodyRows.length > 0 && bodyRows[0].querySelector("th")) {
      parts.push(`<thead>${renderRow(bodyRows[0], true)}</thead>`);
      const rest = bodyRows.slice(1).map((tr) => renderRow(tr, false)).join("");
      if (rest) parts.push(`<tbody>${rest}</tbody>`);
    } else if (bodyRows.length > 0) {
      const html = bodyRows.map((tr) => renderRow(tr, false)).join("");
      if (html) parts.push(`<tbody>${html}</tbody>`);
    }

    if (tfoot) {
      const rows = Array.from(tfoot.querySelectorAll(":scope > tr")).map((tr) => renderRow(tr, false)).join("");
      if (rows) parts.push(`<tfoot>${rows}</tfoot>`);
    }

    parts.push("</table></div>");
    return parts.join("");
  }

  function serializeChildren(node, ctx) {
    let out = "";
    for (const child of Array.from(node.childNodes)) {
      out += serializeNode(child, ctx);
    }
    return out;
  }

  function serializeNode(node, ctx) {
    if (!node) return "";
    if (node.nodeType === 3) {
      return escapeHtml(node.nodeValue || "");
    }
    if (node.nodeType !== 1) return "";

    const el = node;
    const tag = el.tagName.toUpperCase();

    if (SKIP_TAGS.has(tag)) return "";
    if (isHiddenChrome(el)) return "";

    // KaTeX math wrappers (handle before aria-hidden skip inside .katex-html)
    const cls = typeof el.className === "string" ? el.className : "";
    if (el.classList && el.classList.contains("katex-display")) {
      return extractKatex(el, true, ctx);
    }
    if (el.classList && el.classList.contains("katex")) {
      return extractKatex(el, false, ctx);
    }
    if (tag === "MATH") {
      ctx.mathCount += 1;
      const isBlock = el.getAttribute("display") === "block";
      const mml = serializeMathML(el);
      if (!mml) return "";
      return isBlock ? `<div class="math-block">${mml}</div>` : `<span class="math-inline">${mml}</span>`;
    }

    // Skip aria-hidden decorative nodes (after math check above)
    if (el.getAttribute("aria-hidden") === "true") return "";

    // Checkboxes in markdown task lists
    if (tag === "INPUT") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "checkbox") {
        const checked = el.hasAttribute("checked") || el.checked;
        return `<span class="task-box${checked ? " is-checked" : ""}" role="img" aria-label="${checked ? "Completed" : "Incomplete"}"></span>`;
      }
      return "";
    }

    // Code block (<pre>)
    if (tag === "PRE") {
      const codeEl = el.querySelector("code");
      const rawCode = codeEl ? codeEl.textContent : el.textContent;
      const normalized = String(rawCode || "")
        .replace(/\r\n/g, "\n")
        .replace(/\n$/, "");
      if (!normalized.trim()) return "";
      const lang = extractCodeLanguage(el, codeEl);
      ctx.codeBlockCount += 1;
      const langAttr = lang ? ` data-lang="${escapeAttr(lang)}"` : "";
      const langLabel = lang ? escapeHtml(lang) : "text";
      const codeClass = lang ? ` class="language-${escapeAttr(lang)}"` : "";
      return (
        `<div class="code-block"${langAttr}>` +
        `<div class="code-header"><span class="code-lang">${langLabel}</span></div>` +
        `<pre><code${codeClass}>${escapeHtml(normalized)}</code></pre>` +
        `</div>`
      );
    }

    // Tables
    if (tag === "TABLE") {
      return serializeTable(el, ctx);
    }

    // Images
    if (tag === "IMG") {
      if (isLikelyUiAvatar(el)) return "";
      const rawSrc = el.getAttribute("src") || el.currentSrc || "";
      const inlined = tryConvertImageToDataUrl(el, ctx);
      const src = inlined || safeUrl(rawSrc, true);
      if (!src) {
        const altFallback = (el.getAttribute("alt") || "Image").trim();
        ctx.warnings.add("One or more images could not be read and were replaced with a placeholder note.");
        return `<div class="embed-fallback">Image unavailable: ${escapeHtml(altFallback)}</div>`;
      }
      if (inlined) {
        ctx.inlinedImages += 1;
      } else {
        ctx.externalImages += 1;
      }
      ctx.imageCount += 1;
      const alt = (el.getAttribute("alt") || "").trim();
      const natW = el.naturalWidth || 0;
      const natH = el.naturalHeight || 0;
      const dimAttrs = natW > 0 && natH > 0 ? ` width="${natW}" height="${natH}"` : "";
      const originFlag = inlined ? ' data-origin="inline"' : ' data-origin="external"';
      const figCap = alt && !/^image$/i.test(alt) ? `<figcaption>${escapeHtml(alt)}</figcaption>` : "";
      return `<figure class="figure-img"><img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"${dimAttrs}${originFlag} referrerpolicy="no-referrer">${figCap}</figure>`;
    }

    // Large inline SVGs (charts/diagrams) vs small UI icons
    if (tag === "SVG") {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      const w = rect.width || parseFloat(el.getAttribute("width") || "0");
      const h = rect.height || parseFloat(el.getAttribute("height") || "0");
      if (w >= 80 && h >= 50) {
        ctx.imageCount += 1;
        return `<figure class="figure-svg">${sanitizeSvg(el)}</figure>`;
      }
      return "";
    }

    // Rendered canvas widgets (e.g. charts)
    if (tag === "CANVAS") {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      if ((rect.width || el.width) >= 80 && (rect.height || el.height) >= 50) {
        try {
          const dataUrl = el.toDataURL("image/png");
          if (dataUrl && dataUrl !== "data:," && ctx.inlinedBytes + dataUrl.length <= MAX_INLINE_TOTAL_BYTES) {
            ctx.inlinedBytes += dataUrl.length;
            ctx.inlinedImages += 1;
            ctx.imageCount += 1;
            return `<figure class="figure-img"><img src="${escapeAttr(dataUrl)}" alt="Rendered graphic" data-origin="inline"></figure>`;
          }
        } catch {
          // fall through to note
        }
        return `<div class="embed-fallback">Interactive canvas content could not be exported.</div>`;
      }
      return "";
    }

    // Unsupported embedded media
    if (tag === "VIDEO" || tag === "AUDIO" || tag === "IFRAME" || tag === "OBJECT" || tag === "EMBED") {
      const label = el.getAttribute("title") || el.getAttribute("aria-label") || tag.toLowerCase();
      return `<div class="embed-fallback">Embedded ${escapeHtml(tag.toLowerCase())} not included in PDF: ${escapeHtml(label)}</div>`;
    }

    // Links
    if (tag === "A") {
      const href = safeUrl(el.getAttribute("href"), false);
      const inner = serializeChildren(el, ctx);
      if (!inner.trim()) return "";
      if (href) {
        return `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      }
      return inner;
    }

    // Headings
    if (/^H[1-6]$/.test(tag)) {
      const inner = serializeChildren(el, ctx).trim();
      if (!inner) return "";
      const lower = tag.toLowerCase();
      return `<${lower}>${inner}</${lower}>`;
    }

    // Lists
    if (tag === "OL") {
      const start = parseInt(el.getAttribute("start") || "", 10);
      const startAttr = Number.isFinite(start) && start !== 1 ? ` start="${start}"` : "";
      const inner = serializeChildren(el, ctx).trim();
      return inner ? `<ol${startAttr}>${inner}</ol>` : "";
    }
    if (tag === "UL") {
      const inner = serializeChildren(el, ctx).trim();
      return inner ? `<ul>${inner}</ul>` : "";
    }
    if (tag === "LI") {
      const inner = serializeChildren(el, ctx).trim();
      return inner ? `<li>${inner}</li>` : "";
    }

    // Semantic inline & block elements
    const simpleTags = {
      P: "p",
      BR: "br",
      HR: "hr",
      BLOCKQUOTE: "blockquote",
      STRONG: "strong",
      B: "strong",
      EM: "em",
      I: "em",
      U: "u",
      S: "del",
      DEL: "del",
      STRIKE: "del",
      INS: "ins",
      MARK: "mark",
      CODE: "code",
      KBD: "kbd",
      SAMP: "samp",
      SUP: "sup",
      SUB: "sub",
      SMALL: "small",
      DL: "dl",
      DT: "dt",
      DD: "dd",
      FIGCAPTION: "figcaption",
      FIGURE: "figure",
      DETAILS: "div",
      SUMMARY: "p"
    };

    const mapped = simpleTags[tag];
    if (mapped) {
      if (mapped === "br" || mapped === "hr") return `<${mapped}>`;
      const inner = serializeChildren(el, ctx);
      if (mapped === "code") {
        return inner ? `<code>${inner}</code>` : "";
      }
      if (!inner.trim() && !/<(img|svg|math|hr)/i.test(inner)) return "";
      return `<${mapped}>${inner}</${mapped}>`;
    }

    // Container DIV/SPAN/SECTION/etc. — preserve whitespace-pre-wrap plain user blocks nicely
    if (tag === "DIV" && /\bwhitespace-pre-wrap\b/.test(cls)) {
      const hasRichNodes = el.querySelector(
        "p, pre, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, a, code, strong, em, b, i, img, svg, math, .katex, .katex-display"
      );
      if (!hasRichNodes) {
        const raw = el.textContent || "";
        if (!raw.trim()) return "";
        const paragraphs = raw.split(/\n{2,}/).map((chunk) => {
          return `<p>${escapeHtml(chunk).replace(/\n/g, "<br>")}</p>`;
        });
        return paragraphs.join("");
      }
    }

    // Skip duplicate standalone ChatGPT code-header bar sitting immediately before a <pre>
    if (tag === "DIV" && el.nextElementSibling && el.nextElementSibling.tagName === "PRE") {
      const headerTxt = el.textContent.replace(LANG_CLEAN_NOISE_RE, "").trim();
      const hasCopyBtn = Boolean(el.querySelector("button"));
      if (hasCopyBtn && headerTxt.length <= 24) {
        return "";
      }
    }

    // Modern ChatGPT code-block wrapper without inner <pre> (fallback when <code> sits directly inside [data-code-block])
    if (el.hasAttribute("data-code-block") && !el.querySelector("pre")) {
      const codeEl = el.querySelector("code");
      const rawCode = codeEl ? codeEl.textContent : getCleanVisibleText(el);
      const normalized = String(rawCode || "")
        .replace(/\r\n/g, "\n")
        .replace(/\n$/, "");
      if (normalized.trim()) {
        const lang = extractCodeLanguage(null, codeEl || el);
        ctx.codeBlockCount += 1;
        const langAttr = lang ? ` data-lang="${escapeAttr(lang)}"` : "";
        const langLabel = lang ? escapeHtml(lang) : "text";
        const codeClass = lang ? ` class="language-${escapeAttr(lang)}"` : "";
        return (
          `<div class="code-block"${langAttr}>` +
          `<div class="code-header"><span class="code-lang">${langLabel}</span></div>` +
          `<pre><code${codeClass}>${escapeHtml(normalized)}</code></pre>` +
          `</div>`
        );
      }
    }

    // Generic transparent container: pass through children
    return serializeChildren(el, ctx);
  }

  function hasSiblingRichContentOutside(msgEl, candidateNodes) {
    const inside = new Set(candidateNodes);
    const rich = msgEl.querySelectorAll(RICH_MEDIA_SEL);
    for (const node of rich) {
      if (node.tagName === "IMG" && isLikelyUiAvatar(node)) continue;
      if (node.closest("[data-code-block-controls], [data-chatgpt-copy-code], button")) continue;
      let covered = false;
      for (const root of inside) {
        if (root === node || root.contains(node)) {
          covered = true;
          break;
        }
      }
      if (!covered) return true;
    }
    return false;
  }

  function findMessageContentRoot(msgEl, role) {
    // Prefer explicit full markdown / content containers, but never drop sibling code/tables/images/math
    if (role === "assistant") {
      const candidates = [
        "[data-markdown-copy]",
        ".markdown",
        ".prose",
        "[data-message-content]",
        ".message-content"
      ];
      for (const sel of candidates) {
        const matches = filterOutermost(Array.from(msgEl.querySelectorAll(sel)), sel);
        if (matches.length > 0 && !hasSiblingRichContentOutside(msgEl, matches)) {
          return matches;
        }
      }
      return [msgEl];
    }

    // User messages: target bubble/content only when no attached media sits outside it
    for (const sel of [USER_BUBBLE_SEL, "[data-message-content]"]) {
      const matches = filterOutermost(Array.from(msgEl.querySelectorAll(sel)), sel);
      if (matches.length > 0 && !hasSiblingRichContentOutside(msgEl, matches)) {
        return matches;
      }
    }
    return [msgEl];
  }

  function extractSingleMessage(msgEl, fallbackOrder, turnIndex, turnKey, subIdx, ctx, forcedRole, roleNode) {
    const role = forcedRole || inferRole(msgEl);
    if (role === "system" || role === "tool") return null;

    const messageLevelId = getMessageLevelId(msgEl, roleNode);
    const transcriptKey = getTranscriptKey(msgEl, roleNode);

    const id =
      messageLevelId ||
      (transcriptKey ? `tr-${transcriptKey}-${role}` : null) ||
      (turnKey ? `turn-${turnKey}-${role}-${subIdx}` : null) ||
      (turnIndex !== null ? `turn-${turnIndex}-${role}-${subIdx}` : `dom-${role}-${fallbackOrder}`);

    const roots = findMessageContentRoot(msgEl, role);
    const localCtx = {
      mathCount: 0,
      codeBlockCount: 0,
      tableCount: 0,
      imageCount: 0,
      inlinedImages: 0,
      externalImages: 0,
      inlinedBytes: ctx.inlinedBytes,
      warnings: ctx.warnings
    };

    let html = roots.map((r) => serializeNode(r, localCtx)).join("\n").trim();

    // Remove accidental leading/trailing empty breaks.
    html = html.replace(/^(?:<br\s*\/?>|\s)+/i, "").replace(/(?:<br\s*\/?>|\s)+$/i, "").trim();

    // Fallback: if visible non-chrome text exists inside msgEl but wrapper serialization yielded empty
    const cleanText = getCleanVisibleText(msgEl, 160);
    if (!html && cleanText) {
      const stripped = cleanText.replace(/^(you said|chatgpt said):?\s*/i, "").trim();
      if (stripped) {
        html = `<p>${escapeHtml(stripped)}</p>`;
      }
    }

    if (!html) {
      return { empty: true, id, role, turnIndex, turnKey };
    }

    ctx.inlinedBytes = localCtx.inlinedBytes;
    ctx.mathCount += localCtx.mathCount;
    ctx.codeBlockCount += localCtx.codeBlockCount;
    ctx.tableCount += localCtx.tableCount;
    ctx.imageCount += localCtx.imageCount;
    ctx.inlinedImages += localCtx.inlinedImages;
    ctx.externalImages += localCtx.externalImages;

    const snippet = cleanText.replace(/^(you said|chatgpt said):?\s*/i, "").trim();

    return {
      empty: false,
      id,
      role,
      html,
      turnIndex,
      turnKey,
      hasImages: localCtx.imageCount > 0,
      textLength: snippet.length,
      snippet: snippet.slice(0, 120)
    };
  }

  function extractMessagesFromContainer(containerEl, mode, orderCounterRef, seenMap, passKeys, ctx) {
    const turnIndex = parseTurnIndex(containerEl);
    const turnKey = getTurnKey(containerEl) || getTurnKey(containerEl.closest(MODERN_TURN_SEL));
    let targets = [];

    if (mode === "turns" || mode === "legacy") {
      const innerRoleNodes = getOutermostRoleNodes(containerEl);
      if (innerRoleNodes.length > 0) {
        targets = innerRoleNodes.map((rn) => resolveMessageTarget(rn, containerEl));
      } else {
        targets = [{ container: containerEl, roleNode: containerEl, role: inferRole(containerEl) }];
      }
    } else {
      const rootBoundary = getSearchRoot();
      targets = [resolveMessageTarget(containerEl, rootBoundary)];
    }

    const seenContainersInTurn = new Set();

    targets.forEach((entryTarget, subIdx) => {
      const target = entryTarget.container;
      const roleNode = entryTarget.roleNode;
      const role = entryTarget.role || inferRole(target);

      // Avoid emitting two entries if nested label nodes resolved to the same container
      if (seenContainersInTurn.has(target)) {
        return;
      }
      seenContainersInTurn.add(target);

      const messageLevelId = getMessageLevelId(target, roleNode);
      const transcriptKey = getTranscriptKey(target, roleNode);

      const candidateId =
        messageLevelId ||
        (transcriptKey ? `tr-${transcriptKey}-${role}` : null) ||
        (turnKey ? `turn-${turnKey}-${role}-${subIdx}` : null) ||
        (turnIndex !== null ? `turn-${turnIndex}-${role}-${subIdx}` : null);

      // Track DOM order for this pass so virtualized top-loaded turns stay ordered correctly
      if (candidateId) {
        passKeys.push(candidateId);
      } else if (target.__chatpdfOrder !== undefined) {
        passKeys.push(`node-${target.__chatpdfOrder}`);
      }

      // Skip already-extracted message unless previous pass saw it empty
      if (candidateId && seenMap.has(candidateId) && !seenMap.get(candidateId).empty) {
        return;
      }

      const order = orderCounterRef.value++;
      const extracted = extractSingleMessage(target, order, turnIndex, turnKey, subIdx, ctx, role, roleNode);
      if (!extracted) return;

      const key = candidateId || extracted.id;
      if (seenMap.has(key)) {
        const prev = seenMap.get(key);
        if (prev.empty && !extracted.empty) {
          seenMap.set(key, { ...extracted, order: prev.order, subIdx });
        } else if (!extracted.empty && extracted.html.length > prev.html.length) {
          // Prefer fuller render if a turn finished hydrating between scroll steps
          seenMap.set(key, { ...extracted, order: prev.order, subIdx });
        }
        return;
      }

      // Guard against duplicate unnamed captures of the exact same DOM node
      if (target.__chatpdfOrder !== undefined && seenMap.has(`node-${target.__chatpdfOrder}`)) {
        return;
      }
      target.__chatpdfOrder = order;
      const finalKey = candidateId ? key : `node-${order}`;
      if (!candidateId) passKeys.push(finalKey);
      seenMap.set(finalKey, { ...extracted, order, subIdx });
    });
  }

  function mergeOrderedKeys(master, passKeys, preferPrepend) {
    if (passKeys.length === 0) return;
    if (master.length === 0) {
      for (const k of passKeys) {
        if (!master.includes(k)) master.push(k);
      }
      return;
    }

    const indexInMaster = new Map(master.map((k, i) => [k, i]));
    const firstAnchor = passKeys.findIndex((k) => indexInMaster.has(k));

    if (firstAnchor === -1) {
      // No overlap with previously collected turns
      const fresh = passKeys.filter((k, i) => passKeys.indexOf(k) === i && !indexInMaster.has(k));
      if (preferPrepend) {
        master.unshift(...fresh);
      } else {
        master.push(...fresh);
      }
      return;
    }

    // Insert keys before the first overlapping anchor (deduplicated)
    if (firstAnchor > 0) {
      const seenBefore = new Set();
      const before = passKeys.slice(0, firstAnchor).filter((k) => {
        if (indexInMaster.has(k) || seenBefore.has(k)) return false;
        seenBefore.add(k);
        return true;
      });
      if (before.length > 0) {
        const pos = indexInMaster.get(passKeys[firstAnchor]);
        master.splice(pos, 0, ...before);
      }
    }

    // Walk forward inserting any unseen keys right after their preceding known anchor
    let lastKnownPos = master.indexOf(passKeys[firstAnchor]);
    for (let i = firstAnchor + 1; i < passKeys.length; i += 1) {
      const k = passKeys[i];
      const existingPos = master.indexOf(k);
      if (existingPos !== -1) {
        lastKnownPos = existingPos;
      } else {
        master.splice(lastKnownPos + 1, 0, k);
        lastKnownPos += 1;
      }
    }
  }

  function detectConversation() {
    if (!isSupportedHost()) {
      return {
        isSupportedHost: false,
        hasConversation: false,
        title: "",
        messageCount: 0,
        isStreaming: false
      };
    }

    const root = getSearchRoot();
    const found = findTurnContainers(root);
    const uniqueIds = new Set();
    const seenContainers = new Set();
    let count = 0;

    if (found.mode === "turns" || found.mode === "legacy") {
      found.elements.forEach((turnEl) => {
        const innerRoleNodes = getOutermostRoleNodes(turnEl);
        const targets =
          innerRoleNodes.length > 0
            ? innerRoleNodes.map((rn) => resolveMessageTarget(rn, turnEl))
            : [{ container: turnEl, roleNode: turnEl, role: inferRole(turnEl) }];

        targets.forEach(({ container, roleNode, role }) => {
          if (role === "system" || role === "tool") return;
          if (seenContainers.has(container)) return;
          seenContainers.add(container);
          if (!hasVisibleMessageContent(container)) return;

          const id =
            getMessageLevelId(container, roleNode) ||
            (getTranscriptKey(container, roleNode) ? `tr-${getTranscriptKey(container, roleNode)}-${role}` : null);
          if (id) {
            if (uniqueIds.has(id)) return;
            uniqueIds.add(id);
          }
          count += 1;
        });
      });
    } else if (found.elements.length > 0) {
      found.elements.forEach((el) => {
        const { container, roleNode, role } = resolveMessageTarget(el, root);
        if (role === "system" || role === "tool") return;
        if (seenContainers.has(container)) return;
        seenContainers.add(container);
        if (!hasVisibleMessageContent(container)) return;

        const id =
          getMessageLevelId(container, roleNode) ||
          (getTranscriptKey(container, roleNode) ? `tr-${getTranscriptKey(container, roleNode)}-${role}` : null);
        if (id) {
          if (uniqueIds.has(id)) return;
          uniqueIds.add(id);
        }
        count += 1;
      });
    }

    const hasConversation = count > 0;
    return {
      isSupportedHost: true,
      hasConversation,
      title: hasConversation ? extractTitle() : "",
      messageCount: count,
      isStreaming: isStreamingActive(),
      url: location.href
    };
  }

  async function extractConversation(options = {}) {
    if (!isSupportedHost()) {
      return {
        ok: false,
        code: "UNSUPPORTED_HOST",
        error: "Open a ChatGPT conversation on chatgpt.com or chat.openai.com to export it."
      };
    }

    const initialFound = findTurnContainers();
    if (initialFound.elements.length === 0) {
      return {
        ok: false,
        code: "EMPTY_CONVERSATION",
        error: "No messages were found on this page. Open a ChatGPT conversation and try again."
      };
    }

    const warningsSet = new Set();
    const ctx = {
      mathCount: 0,
      codeBlockCount: 0,
      tableCount: 0,
      imageCount: 0,
      inlinedImages: 0,
      externalImages: 0,
      inlinedBytes: 0,
      warnings: warningsSet
    };

    const streaming = isStreamingActive();
    if (streaming) {
      warningsSet.add("A response was still generating during export. Wait for completion if the last message looks cut off.");
    }

    const seenMap = new Map();
    const orderedKeys = [];
    const orderCounterRef = { value: 0 };
    const foundTurnIndices = new Set();
    let usedScrollSweep = false;

    const captureCurrentDom = (preferPrepend = false) => {
      const root = getSearchRoot();
      const found = findTurnContainers(root);
      const passKeys = [];
      found.elements.forEach((el) => {
        const ti = parseTurnIndex(el);
        if (ti !== null) foundTurnIndices.add(ti);
        extractMessagesFromContainer(el, found.mode, orderCounterRef, seenMap, passKeys, ctx);
      });
      mergeOrderedKeys(orderedKeys, passKeys, preferPrepend);
    };

    // Always capture the currently rendered DOM first
    captureCurrentDom(false);

    // Perform a safe scroll sweep for long / virtualized conversations
    const allowSweep = options.scrollSweep !== false;
    const scrollEl = allowSweep ? findScrollContainer(initialFound.elements[0]) : null;
    if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight + 120) {
      usedScrollSweep = true;
      const originalTop = scrollEl.scrollTop;
      try {
        // Check if scrolling to top reveals lazily prepended older turns
        scrollEl.scrollTop = 0;
        await nextFrame();
        await sleep(SCROLL_SETTLE_MS);
        let prevHeight = scrollEl.scrollHeight;
        for (let p = 0; p < MAX_TOP_EXPAND_POLLS; p += 1) {
          captureCurrentDom(true);
          if (scrollEl.scrollHeight > prevHeight + 20) {
            prevHeight = scrollEl.scrollHeight;
            scrollEl.scrollTop = 0;
            await sleep(SCROLL_SETTLE_MS + 40);
          } else {
            break;
          }
        }

        const step = Math.max(400, Math.round(scrollEl.clientHeight * 0.8));
        let stepsTaken = 0;
        let pos = step;
        while (pos < scrollEl.scrollHeight && stepsTaken < MAX_SCROLL_STEPS) {
          scrollEl.scrollTop = pos;
          await nextFrame();
          await sleep(SCROLL_SETTLE_MS);
          captureCurrentDom(false);
          pos += step;
          stepsTaken += 1;
        }

        // Always settle at bottom once to capture final turns
        scrollEl.scrollTop = scrollEl.scrollHeight;
        await nextFrame();
        await sleep(SCROLL_SETTLE_MS);
        captureCurrentDom(false);

        if (stepsTaken >= MAX_SCROLL_STEPS && pos < scrollEl.scrollHeight) {
          warningsSet.add("This conversation is very long; some lower turns may not have been scrolled into view.");
        }
      } finally {
        scrollEl.scrollTop = originalTop;
        await nextFrame();
      }
    }

    // Collect & order messages cleanly
    const orderedPosition = new Map(orderedKeys.map((k, i) => [k, i]));
    const entries = Array.from(seenMap.entries()).map(([key, entry]) => ({
      ...entry,
      _key: key,
      _pos: orderedPosition.has(key) ? orderedPosition.get(key) : Number.MAX_SAFE_INTEGER
    }));
    entries.sort((a, b) => {
      if (a.turnIndex !== null && b.turnIndex !== null && a.turnIndex !== b.turnIndex) {
        return a.turnIndex - b.turnIndex;
      }
      if (a._pos !== b._pos) return a._pos - b._pos;
      if (a.order !== b.order) return a.order - b.order;
      return (a.subIdx || 0) - (b.subIdx || 0);
    });

    // Check for gaps in numbered conversation turns (virtualized turns that didn't hydrate)
    if (foundTurnIndices.size >= 2) {
      const sortedIdx = Array.from(foundTurnIndices).sort((a, b) => a - b);
      const minT = sortedIdx[0];
      const maxT = sortedIdx[sortedIdx.length - 1];
      let missing = 0;
      for (let t = minT; t <= maxT; t += 1) {
        if (!foundTurnIndices.has(t)) missing += 1;
      }
      if (missing > 0) {
        warningsSet.add(
          `${missing} conversation turn${missing === 1 ? "" : "s"} could not be located in the DOM (may be unloaded or hidden by the page).`
        );
      }
    }

    const hydratedKeys = new Set(
      entries
        .filter((e) => !e.empty && e.turnKey)
        .map((e) => e.turnKey)
    );
    const hydratedTurnIndices = new Set(
      entries
        .filter((e) => !e.empty && e.turnIndex !== null)
        .map((e) => e.turnIndex)
    );

    let skippedCount = 0;
    const messages = [];
    for (const entry of entries) {
      if (entry.empty) {
        if (
          (entry.turnIndex !== null && hydratedTurnIndices.has(entry.turnIndex)) ||
          (entry.turnKey && hydratedKeys.has(entry.turnKey))
        ) {
          continue; // Earlier unhydrated placeholder for a turn that later loaded
        }
        skippedCount += 1;
        continue;
      }
      messages.push({
        id: entry.id,
        role: entry.role,
        html: entry.html,
        hasImages: entry.hasImages,
        textLength: entry.textLength,
        snippet: entry.snippet
      });
    }

    if (messages.length === 0) {
      return {
        ok: false,
        code: "EMPTY_CONTENT",
        error: "Messages were detected, but no exportable content could be extracted."
      };
    }

    if (skippedCount > 0) {
      warningsSet.add(
        `${skippedCount} empty or non-text message${skippedCount === 1 ? "" : "s"} could not be extracted.`
      );
    }

    if (ctx.externalImages > 0) {
      warningsSet.add(
        `${ctx.externalImages} image${ctx.externalImages === 1 ? "" : "s"} could not be embedded locally and may require an active session to display.`
      );
    }

    const title = extractTitle(messages);
    const userCount = messages.filter((m) => m.role === "user").length;
    const assistantCount = messages.filter((m) => m.role === "assistant").length;

    return {
      ok: true,
      title,
      url: location.href,
      exportedAt: new Date().toISOString(),
      messages: messages.map(({ id, role, html, hasImages }) => ({ id, role, html, hasImages })),
      stats: {
        totalMessages: messages.length,
        userCount,
        assistantCount,
        codeBlockCount: ctx.codeBlockCount,
        tableCount: ctx.tableCount,
        mathCount: ctx.mathCount,
        imageCount: ctx.imageCount,
        skippedCount,
        isStreaming: streaming,
        usedScrollSweep,
        inlinedImages: ctx.inlinedImages,
        externalImages: ctx.externalImages
      },
      warnings: Array.from(warningsSet)
    };
  }

  window.__CHATPDF_EXTRACTOR__ = {
    version: 4,
    detect: detectConversation,
    extract: extractConversation
  };
})();
