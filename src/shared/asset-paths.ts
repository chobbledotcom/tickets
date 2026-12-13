// effects: pure
/**
 * Asset paths with cache-busting support.
 * In dev, paths are plain. At build time, the build script
 * replaces this module to append a build timestamp.
 */

/* jscpd:ignore-start -- static asset path constants */
/** CSS stylesheet path, cache-busted at build time */
export const CSS_PATH = "/style.css";

/** Admin JS path, cache-busted at build time */
export const JS_PATH = "/admin.js";

/** Scanner JS path, cache-busted at build time */
export const SCANNER_JS_PATH = "/scanner.js";

/** Warehouse stock scanner JS path, cache-busted at build time */
export const STOCK_SCANNER_JS_PATH = "/stock-scanner.js";

/** iframe-resizer parent JS path, cache-busted at build time */
export const IFRAME_RESIZER_PARENT_JS_PATH = "/iframe-resizer-parent.js";

/** iframe-resizer child JS path, cache-busted at build time */
export const IFRAME_RESIZER_CHILD_JS_PATH = "/iframe-resizer-child.js";

/** Embed loader JS path, cache-busted at build time */
export const EMBED_JS_PATH = "/embed.js";

/** Contact form (Botpoison) JS path, cache-busted at build time */
export const CONTACT_JS_PATH = "/contact.js";

/** Icon sprite path, cache-busted at build time */
export const ICONS_PATH = "/icons.svg";

/** Build-time CDN origin, or null for a self-contained bundle/dev server. */
export const ASSET_CDN_ORIGIN: string | null = null;
/* jscpd:ignore-end */

/** Build-time map of guide slug to its CDN-hosted MP4. It is empty when the
 * build published no guide videos, and the admin camera link renders only when
 * a guide has an entry. The edge build replaces this module with the baked-in
 * value. The server-only guide-videos module can read a local override. */
export const GUIDE_VIDEOS: Readonly<Record<string, { video: string }>> = {};
