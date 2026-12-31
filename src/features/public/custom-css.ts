/**
 * A page can reach a different isolate from its stylesheet request. Only
 * the primary can match the requested version to the CSS in one read.
 *
 * The response is always `text/css`, even when the setting is blank, so a
 * browser can only ever treat the body as a stylesheet.
 */

import { requireOnePrimary } from "#db/client.ts";
import { STORED_VERSION_TEXT } from "#db/settings/version.ts";
import { sql } from "#db/sql.ts";
import { encodeBody } from "#features/http/response.ts";
import { PUBLIC_IMMUTABLE } from "#shared/cache-headers.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

export const CSS_CONTENT_TYPE = "text/css; charset=utf-8";

const stylesheet = sql`SELECT
  ${STORED_VERSION_TEXT} AS version,
  COALESCE((SELECT value FROM settings WHERE key = ${CONFIG_KEYS.CUSTOM_CSS}), '') AS css`;

export const handleCustomCss = async (request: Request): Promise<Response> => {
  const { css, version } = await requireOnePrimary<{
    css: string;
    version: string;
  }>(stylesheet);
  const query = new URL(request.url).searchParams;
  const current = query.size === 1 && query.get("v") === version;
  return new Response(encodeBody(css), {
    headers: {
      "cache-control": current ? PUBLIC_IMMUTABLE : "no-store",
      "content-type": CSS_CONTENT_TYPE,
    },
  });
};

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
