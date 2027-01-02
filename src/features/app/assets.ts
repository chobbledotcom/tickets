/**
 * Static asset routes - CSS, JS, and favicon with long cache
 */

import { dirname, fromFileUrl, join } from "@std/path";
import { encodeBody } from "#features/http/response.ts";
import { once } from "#fp";
import { PUBLIC_IMMUTABLE } from "#shared/cache/headers.ts";
import { CSS, JS, SVG } from "#shared/content-types.ts";

const currentDir = dirname(fromFileUrl(import.meta.url));
const staticDir = join(currentDir, "..", "..", "ui", "static");

const CACHE_HEADERS = { "cache-control": PUBLIC_IMMUTABLE };

/** Create a handler that serves a static file with the given content type */
const staticHandler = (
  filename: string,
  contentType: string,
  headers: Record<string, string> = CACHE_HEADERS,
): (() => Response) => {
  const content = encodeBody(Deno.readTextFileSync(join(staticDir, filename)));
  return () =>
    new Response(content, {
      headers: { "content-type": contentType, ...headers },
    });
};

/* jscpd:ignore-start -- declarative static asset handler exports */
export const handleFavicon = staticHandler("favicon.svg", SVG);
export const handleIcons = staticHandler("icons.svg", SVG);
export const handleStyleCss = staticHandler("style.css", CSS);
export const handleAdminJs = staticHandler("admin.js", JS);
export const handleLogisticsMapCss = staticHandler("logistics-map.css", CSS);
export const handleLogisticsMapJs = staticHandler("logistics-map.js", JS);
export const handleMarkdownEditorJs = staticHandler("markdown-editor.js", JS);
export const handleScannerJs = staticHandler("scanner.js", JS);
export const handleStockScannerJs = staticHandler("stock-scanner.js", JS);
/** The service worker must revalidate on every scanner page load, so an
 * updated worker registers instead of a year-old cached one. */
export const handleScannerSwJs = staticHandler("scanner-sw.js", JS, {
  "cache-control": "no-cache",
});
export const handleEmbedJs = staticHandler("embed.js", JS);
export const handleContactJs = staticHandler("contact.js", JS);
export const handleIframeResizerParentJs = staticHandler(
  "iframe-resizer-parent.js",
  JS,
);
export const handleIframeResizerChildJs = staticHandler(
  "iframe-resizer-child.js",
  JS,
);
/* jscpd:ignore-end */

/** The raw ESM body of the external-order widget (`/order.js`). Exposed here —
 * rather than read in the handler — so the edge build inlines it the same way
 * it inlines the other static assets. The dynamic `/order.js` route prepends
 * the per-request catalog to this string. Returns the unencoded source text.
 *
 * The widget body never changes for the life of the process, and `/order.js` is
 * hit on every embedding page load. The file is read once and cached. (The
 * edge build replaces this whole module with a pre-inlined constant. The cache
 * only spares the per-request `readTextFileSync` on the Deno dev/Deploy path.) */
export const orderWidgetBody = once((): string =>
  Deno.readTextFileSync(join(staticDir, "order.js")),
);
