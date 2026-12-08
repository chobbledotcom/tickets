// effects: pure
/// <reference lib="dom" />
/**
 * Entry point for the rich markdown editor bundle (`/markdown-editor.js`).
 *
 * ProseMirror is the heaviest client dependency, and most admin pages have
 * no markdown field. The editor therefore ships as its own bundle instead of
 * inside `admin.js`. The loader (`admin/markdown-editor-loader.ts`) injects
 * this script only when the page contains a markdown textarea. By then the
 * DOM is ready and the preview module already laid out the footer strips for
 * the toggle buttons.
 */

import { enhanceMarkdownTextarea } from "./admin/markdown-editor.ts";
import { forEachMatch } from "./dom.ts";

forEachMatch<HTMLTextAreaElement>(
  "textarea[data-markdown-preview]",
  enhanceMarkdownTextarea,
);
