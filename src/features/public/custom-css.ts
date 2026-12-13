/**
 * Served with the same long, immutable cache as the static assets, so the CDN
 * answers almost every request. The stylesheet route is the only route that
 * reads the custom_css value. The CSP builder reads the same cached snapshot
 * from the standard settings load, never a query of its own, when it names
 * the stylesheet's fonts. The page `<link>` cache-busts with
 * `?v=<settings version>`, so an edit bumps the version and is fetched fresh.
 *
 * The response is always `text/css`, even when the setting is blank, so a
 * browser can only ever treat the body as a stylesheet.
 */

import { settingsRead } from "#db/settings/read.ts";
import { encodeBody } from "#routes/response.ts";
import { PUBLIC_IMMUTABLE } from "#shared/cache-headers.ts";

export const CSS_CONTENT_TYPE = "text/css; charset=utf-8";

/** Handle `GET /custom.css`. */
export const handleCustomCss = (): Response =>
  // Pre-encode to bytes: Bunny Edge intermittently fails to decode raw string
  // bodies, so all text responses go out as Uint8Array (see encodeBody).
  new Response(encodeBody(settingsRead.customCss), {
    headers: {
      "cache-control": PUBLIC_IMMUTABLE,
      "content-type": CSS_CONTENT_TYPE,
    },
  });

/** True when a response is already a stylesheet (content-type is `text/css`). */
export const isCssResponse = (response: Response): boolean =>
  (response.headers.get("content-type") ?? "").includes("text/css");

/**
 * Empty, uncached stylesheet served for `/custom.css` when the request pipeline
 * otherwise answers with an HTML system page (site-not-activated,
 * migration-in-progress, transient error). The public layout links
 * `/custom.css` on *every* page — including those system pages — so returning
 * HTML there trips the browser's strict MIME check. This keeps the asset a
 * stylesheet in every state. It is deliberately `no-store` so it can never be
 * cached in place of the operator's real CSS once the site is healthy.
 */
export const emptyCustomCssResponse = (): Response =>
  new Response(encodeBody(""), {
    headers: {
      "cache-control": "no-store",
      "content-type": CSS_CONTENT_TYPE,
    },
  });
