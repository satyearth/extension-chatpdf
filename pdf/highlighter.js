/**
 * ChatPDF — Lightweight Offline Syntax Highlighter
 *
 * Uses the botanical print-safe palette from the ChatPDF design system.
 * Tokenizes plain source text into semantic spans without altering any
 * characters, whitespace, or line breaks so copied code remains exact.
 */
(function initChatPDFHighlighter() {
  "use strict";

  const MAX_HIGHLIGHT_CHARS = 30000;

  const KEYWORDS = {
    python: new Set([
      "False", "None", "True", "and", "as", "assert", "async", "await", "break",
      "class", "continue", "def", "del", "elif", "else", "except", "finally",
      "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal",
      "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", "match", "case"
    ]),
    javascript: new Set([
      "async", "await", "break", "case", "catch", "class", "const", "continue",
      "debugger", "default", "delete", "do", "else", "export", "extends", "false",
      "finally", "for", "from", "function", "if", "import", "in", "instanceof",
      "let", "new", "null", "of", "return", "static", "super", "switch", "this",
      "throw", "true", "try", "typeof", "undefined", "var", "void", "while", "with", "yield"
    ]),
    typescript: new Set([
      "abstract", "any", "as", "async", "await", "boolean", "break", "case", "catch",
      "class", "const", "continue", "declare", "default", "delete", "do", "else",
      "enum", "export", "extends", "false", "finally", "for", "from", "function",
      "if", "implements", "import", "in", "infer", "instanceof", "interface", "is",
      "keyof", "let", "module", "namespace", "never", "new", "null", "number", "of",
      "private", "protected", "public", "readonly", "return", "static", "string",
      "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined",
      "unknown", "var", "void", "while", "yield"
    ]),
    sql: new Set([
      "ADD", "ALL", "ALTER", "AND", "AS", "ASC", "BETWEEN", "BY", "CASE", "CAST",
      "CHECK", "COLUMN", "COMMIT", "CONSTRAINT", "CREATE", "CROSS", "DATABASE",
      "DEFAULT", "DELETE", "DESC", "DISTINCT", "DROP", "ELSE", "END", "EXISTS",
      "FALSE", "FOREIGN", "FROM", "FULL", "GROUP", "HAVING", "IN", "INDEX", "INNER",
      "INSERT", "INTO", "IS", "JOIN", "KEY", "LEFT", "LIKE", "LIMIT", "NOT", "NULL",
      "OFFSET", "ON", "OR", "ORDER", "OUTER", "PRIMARY", "REFERENCES", "RIGHT",
      "ROLLBACK", "SELECT", "SET", "TABLE", "THEN", "TRUE", "UNION", "UNIQUE",
      "UPDATE", "VALUES", "VIEW", "WHEN", "WHERE", "WITH"
    ]),
    bash: new Set([
      "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
      "case", "esac", "function", "in", "select", "return", "exit", "export",
      "local", "readonly", "unset", "source", "cd", "echo", "printf", "sudo",
      "git", "npm", "npx", "node", "python", "python3", "pip", "curl", "ls", "grep"
    ]),
    c_like: new Set([
      "auto", "bool", "break", "case", "catch", "char", "class", "const", "continue",
      "default", "defer", "do", "double", "else", "enum", "extern", "false", "float",
      "fn", "for", "func", "go", "goto", "if", "impl", "import", "in", "int", "interface",
      "let", "long", "loop", "map", "match", "mod", "mut", "namespace", "new", "nil",
      "null", "package", "private", "protected", "pub", "public", "range", "return",
      "select", "self", "short", "signed", "sizeof", "static", "string", "struct",
      "switch", "template", "this", "throw", "trait", "true", "try", "type", "typedef",
      "typename", "union", "unsigned", "use", "using", "var", "virtual", "void", "volatile",
      "where", "while"
    ])
  };

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function wrap(cls, text) {
    return `<span class="tok-${cls}">${escapeHtml(text)}</span>`;
  }

  function getRuleConfig(lang) {
    const l = (lang || "").toLowerCase();
    if (l === "python" || l === "py") {
      return { keywords: KEYWORDS.python, hashComment: true, slashComment: false, dashComment: false, tripleQuote: true };
    }
    if (l === "javascript" || l === "js" || l === "jsx" || l === "mjs" || l === "cjs") {
      return { keywords: KEYWORDS.javascript, slashComment: true, blockComment: true, backtick: true };
    }
    if (l === "typescript" || l === "ts" || l === "tsx") {
      return { keywords: KEYWORDS.typescript, slashComment: true, blockComment: true, backtick: true };
    }
    if (l === "sql") {
      return { keywords: KEYWORDS.sql, dashComment: true, blockComment: true, caseInsensitive: true };
    }
    if (l === "bash" || l === "sh" || l === "shell" || l === "zsh" || l === "yaml" || l === "yml" || l === "toml" || l === "r") {
      return { keywords: l === "bash" || l === "sh" || l === "shell" || l === "zsh" ? KEYWORDS.bash : null, hashComment: true };
    }
    if (l === "json" || l === "jsonc") {
      return { json: true, slashComment: l === "jsonc" };
    }
    if (["c", "cpp", "csharp", "java", "go", "rust", "kotlin", "swift", "php", "dart", "scala"].includes(l)) {
      return { keywords: KEYWORDS.c_like, slashComment: true, blockComment: true };
    }
    if (l === "css" || l === "scss") {
      return { blockComment: true, slashComment: l === "scss", css: true };
    }
    if (l === "html" || l === "xml" || l === "svg") {
      return { markup: true };
    }
    return null;
  }

  function highlightMarkup(src) {
    const re = /(<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:-]*|\/>|>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b[a-zA-Z_:][\w:.-]*(?==))/g;
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith("<!--")) out += wrap("cm", tok);
      else if (tok.startsWith("<") || tok === ">" || tok === "/>") out += wrap("kw", tok);
      else if (tok.startsWith('"') || tok.startsWith("'")) out += wrap("st", tok);
      else out += wrap("fn", tok);
      last = m.index + tok.length;
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function highlightJson(src) {
    const re = /(\/\/[^\n]*|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];
      if (tok.startsWith("//")) out += wrap("cm", tok);
      else if (tok.startsWith('"')) {
        const after = src.slice(m.index + tok.length);
        out += /^\s*:/.test(after) ? wrap("fn", tok) : wrap("st", tok);
      } else if (/^(?:true|false|null)$/.test(tok)) {
        out += wrap("kw", tok);
      } else {
        out += wrap("nm", tok);
      }
      last = m.index + tok.length;
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function highlightGeneric(src, cfg) {
    const parts = [];
    if (cfg.blockComment) parts.push("/\\*[\\s\\S]*?\\*/");
    if (cfg.slashComment) parts.push("//[^\\n]*");
    if (cfg.hashComment) parts.push("#[^\\n]*");
    if (cfg.dashComment) parts.push("--[^\\n]*");
    if (cfg.tripleQuote) parts.push('"""[\\s\\S]*?"""', "'''[\\s\\S]*?'''");
    parts.push('"(?:\\\\.|[^"\\\\])*"', "'(?:\\\\.|[^'\\\\])*'");
    if (cfg.backtick) parts.push("`(?:\\\\.|[^`\\\\])*`");
    parts.push("\\b0x[0-9a-fA-F]+\\b", "\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b");
    parts.push("\\b[A-Za-z_][A-Za-z0-9_]*\\b");

    const re = new RegExp(parts.join("|"), "g");
    let out = "";
    let last = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) out += escapeHtml(src.slice(last, m.index));
      const tok = m[0];

      if (
        (cfg.slashComment && tok.startsWith("//")) ||
        (cfg.blockComment && tok.startsWith("/*")) ||
        (cfg.hashComment && tok.startsWith("#")) ||
        (cfg.dashComment && tok.startsWith("--"))
      ) {
        out += wrap("cm", tok);
      } else if (tok[0] === '"' || tok[0] === "'" || tok[0] === "`") {
        out += wrap("st", tok);
      } else if (/^\d/.test(tok)) {
        out += wrap("nm", tok);
      } else if (cfg.keywords) {
        const lookup = cfg.caseInsensitive ? tok.toUpperCase() : tok;
        if (cfg.keywords.has(lookup)) {
          out += wrap("kw", tok);
        } else if (src[m.index + tok.length] === "(") {
          out += wrap("fn", tok);
        } else {
          out += escapeHtml(tok);
        }
      } else if (cfg.css && src[m.index + tok.length] === ":") {
        out += wrap("fn", tok);
      } else if (src[m.index + tok.length] === "(") {
        out += wrap("fn", tok);
      } else {
        out += escapeHtml(tok);
      }

      last = m.index + tok.length;
    }
    if (last < src.length) out += escapeHtml(src.slice(last));
    return out;
  }

  function highlightElement(codeEl, lang) {
    if (!codeEl) return;
    const raw = codeEl.textContent || "";
    if (!raw || raw.length > MAX_HIGHLIGHT_CHARS) return;

    const cfg = getRuleConfig(lang);
    if (!cfg) return;

    if (cfg.markup) {
      codeEl.innerHTML = highlightMarkup(raw);
    } else if (cfg.json) {
      codeEl.innerHTML = highlightJson(raw);
    } else {
      codeEl.innerHTML = highlightGeneric(raw, cfg);
    }
  }

  function highlightContainer(root) {
    if (!root) return;
    root.querySelectorAll(".code-block").forEach((block) => {
      const codeEl = block.querySelector("pre > code");
      const lang = block.getAttribute("data-lang") || "";
      highlightElement(codeEl, lang);
    });
  }

  window.ChatPDFHighlighter = {
    highlightElement,
    highlightContainer
  };
})();
