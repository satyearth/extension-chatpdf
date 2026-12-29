# ChatPDF

Export the currently open ChatGPT conversation as a clean, customizable PDF with a lightweight, privacy-focused Chromium extension.

## Overview

ChatPDF is a Manifest V3 browser extension written in vanilla HTML, CSS, and JavaScript. It reads the rendered DOM of the active conversation on `chatgpt.com` or `chat.openai.com`, builds a print-first HTML preview locally inside the browser, and hands it to Chromium's native **Save as PDF** engine.

It requires no backend server, no account, no API key, and no external CDN dependencies. It does not bypass authentication or call private ChatGPT APIs.

## Features

**Conversation extraction**
- Exports the currently open, authenticated ChatGPT conversation (user prompts and assistant replies in original order).
- Detects the conversation title, export date, message count, and whether a response is still streaming.
- Supports both current 2026 ChatGPT DOM containers (`data-turn-key`, `data-virtualized-turn`, `data-conversation-role`, `data-user-message-bubble`, `data-chatgpt-assistant-response`, `data-code-block`) and older `conversation-turn-*` / `data-message-author-role` layouts.
- Resolves hidden screen-reader heading labels (`sr-only` `h4` elements) to their enclosing message wrappers without leaking labels or copy buttons into the PDF.
- Scopes extraction to the active SPA page shell (`data-app-shell-active-page`) so cached background routes are ignored.
- Performs a bounded scroll sweep for long and virtualized threads, preserves chronological order when older turns load above the viewport, deduplicates turns, restores the original scroll position, and reports turn gaps or skipped empty messages.

**Content formatting**
- Headings (`h1`–`h6`), paragraphs, bold, italic, underline, strikethrough, inline code, links, and blockquotes.
- Ordered lists (preserving `start`), unordered lists, nested lists, and task-list checkboxes.
- Tables with hairline row separators, spanning cells (`colspan`/`rowspan`), automatic right-alignment for numeric columns, and repeating `<thead>` headers across page breaks.
- Fenced code blocks with language labels, preserved indentation, line wrapping, and offline syntax highlighting (`python`, `javascript`, `typescript`, `sql`, `bash`/`shell`, `yaml`, `json`, `css`, `html`/`xml`, and C-like languages).
- Images (inlined locally via canvas when permitted, with original proportions and `referrerpolicy="no-referrer"` when left external), large inline SVGs, and inline/block MathML equations (falling back to LaTeX source text when MathML is unavailable).
- Clean inline fallback notices for unsupported embeds (`video`, `audio`, `iframe`, `object`, `embed`, tainted `canvas`) and images that fail to load.

**Print & preview workflow**
- Opens a local preview tab with live controls for filename, page size, theme, margins, header/footer, and page numbers before printing.
- Outputs selectable vector text with embedded static TrueType fonts (`Type0` CIDFont outlines, no `Type3` fallback).
- Zero watermarks, background stamps, repeated brand headers, or promotional footers.
- Pagination rules keep headings, role labels, code headers, captions, and lead-in paragraphs attached to following content while trimming trailing padding on the final message to avoid blank trailing pages.

## PDF Customization

| Option | Values |
| --- | --- |
| **Themes** | `Botanical` (white paper, warm ivory prompts, green accents), `Editorial` (serif headings, warm neutral palette), `Minimal` (grayscale for monochrome printing) |
| **Page size** | `A4`, `Letter` |
| **Margins** | `Compact` (12 mm), `Standard` (20 mm), `Generous` (25 mm) |
| **Header & footer** | Optional running conversation title in top-left (suppressed on page 1) and export date in bottom-left |
| **Page numbers** | Optional `page / total` counter in bottom-right |
| **File name** | Editable filename applied to the browser's Save as PDF default title |

## Browser Support

Single Manifest V3 codebase supporting:

- **Google Chrome** 120+ (131+ recommended for CSS `@page` margin headers, footers, and page numbers)
- **Microsoft Edge**
- **Brave Browser**

## Installation

Install unpacked in developer mode:

1. Clone or download this repository:
   ```sh
   git clone https://github.com/satyearth/extension-chatpdf.git
   ```
   If downloading as a ZIP from GitHub, extract it first.
2. Open the extensions page in your browser:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the `extension-chatpdf` directory (the folder containing `manifest.json`).
5. Optionally pin **ChatPDF** to your toolbar.

If you reload or update the extension while a ChatGPT tab is already open, refresh that tab before exporting.

## How to Use

1. Open a conversation on `chatgpt.com` or `chat.openai.com`.
2. Click the **ChatPDF** icon in the toolbar.
3. Confirm the detected title and message count (wait if the status shows **Generating**).
4. Adjust the filename, page size, theme, margins, header/footer, or page number options if needed.
5. Click **Export PDF**.
6. A preview tab opens and launches the browser print dialog. Select **Save as PDF** as the destination.
7. Disable the browser's built-in **Headers and footers** checkbox to avoid duplicating ChatPDF's margin text.

If you cancel the print dialog, the preview tab stays open so you can change layout settings and click **Save as PDF** again.

## Privacy & Security

- **Local-only processing:** Conversation extraction, HTML sanitization, syntax highlighting, and PDF preview generation run entirely in your browser. There is no backend, account, API key, analytics, or telemetry.
- **Data handling:** Layout preferences are saved in `chrome.storage.local`. Extracted conversation data is never written to persistent storage; it is transferred briefly in memory via `chrome.storage.session` using a random key, deleted immediately when the preview tab reads it, and expired entries (older than two minutes) are swept before each export and on browser startup or extension install/update.
- **Sanitization:** Extracted content is rebuilt through strict allowlists for HTML tags, link protocols (`http:`, `https:`, `mailto:`), MathML, and inline SVGs (stripping scripts, event handlers, styles, SMIL elements, rawtext tags, external SVG `url(...)` references, and prefixing SVG IDs). CSS `@page` strings strip control characters including form feed (`\f`), and filenames strip control/bidirectional characters and guard Windows reserved device names.
- **Permissions:**

| Permission / Scope | Purpose |
| --- | --- |
| `activeTab` | Access the active tab when you click the extension icon. |
| `scripting` | Inject the local extractor into a ChatGPT tab opened before installing or reloading the extension. |
| `storage` | Save layout preferences (`chrome.storage.local`) and pass the current export temporarily (`chrome.storage.session`). |
| `https://chatgpt.com/*`, `https://chat.openai.com/*` | Content script host scope. No unrelated websites are accessed. |

## Limitations

- Exports only the **currently open conversation**. It cannot bulk-export an entire account history and does not run on arbitrary websites.
- Relies on ChatGPT's rendered DOM rather than private APIs, so future UI changes on ChatGPT may require selector updates in `scripts/extractor.js`.
- Very long virtualized threads may still omit off-screen turns if ChatGPT does not mount them during scrolling; ChatPDF warns when gaps in numbered turns are detected.
- Saving the final `.pdf` file requires confirming **Save as PDF** in the browser print dialog. Silent direct downloads are intentionally not used because they would require broad debugging permissions.
- Cross-origin images that block canvas reading (or exceed the 6 MB inline image budget kept under Chromium's 10 MB session storage quota) remain linked to their original URLs with `referrerpolicy="no-referrer"`, so they may require an active session or fail to load in the preview. Broken images are replaced with an inline notice.
- Interactive embeds (`<iframe>`, `<video>`, `<audio>`, tainted `<canvas>`) cannot be rendered in a static PDF and appear as fallback notes.
- CSS `@page` margin headers, footers, and page numbers require Chromium 131+; older builds omit those margin labels while still printing the conversation body.
- Bundled `Source Sans 3` and `JetBrains Mono` subsets cover Latin and Latin Extended character sets only; other scripts fall back to installed system fonts.

## Project Structure

```text
extension-chatpdf/
├── manifest.json            # Chromium Manifest V3 configuration
├── popup/
│   ├── popup.html           # Toolbar popup markup
│   ├── popup.css            # Popup styles
│   └── popup.js             # Conversation detection, preferences, and export trigger
├── scripts/
│   ├── background.js        # Expired session payload cleanup on startup/install
│   ├── content.js           # Message bridge on chatgpt.com and chat.openai.com
│   └── extractor.js         # Local DOM extractor, sanitizer, and scroll sweeper
├── pdf/
│   ├── viewer.html          # Local print preview page and live controls toolbar
│   ├── viewer.js            # Session loader, image wait handler, and print trigger
│   ├── templates.js         # Document markup and dynamic @page stylesheet builder
│   ├── highlighter.js       # Offline syntax highlighter for fenced code blocks
│   └── pdf.css              # Print-first stylesheet and themes
├── assets/
│   ├── fonts/               # Self-hosted static Source Sans 3 & JetBrains Mono TTFs + OFL.txt
│   └── icons/               # Vector master icon (icon.svg) and 16/32/48/128 PNG icons
├── README.md
├── LICENSE
└── .gitignore
```

## Fonts & Attribution

Self-hosted static TrueType subsets bundled in `assets/fonts/` (generated from Google Fonts Latin and Latin Extended subsets):

- **Source Sans 3** (weights 400, 600, 700) — Copyright 2010–2023 Adobe Systems Incorporated.
- **JetBrains Mono** (weights 400, 600) — Copyright 2020 The JetBrains Mono Project Authors.

Both font families are distributed under the SIL Open Font License 1.1. See [assets/fonts/OFL.txt](assets/fonts/OFL.txt).

## License

MIT License — see [LICENSE](LICENSE).
