/**
 * Not a static asset route, because the response depends on mutable settings
 * and the request `Origin`.
 *
 * With the feature off, it returns a console-notice stub with no listing data.
 * Owners who left the tag in place learn why, and no slug leaks.
 */

import { getCatalogListings } from "#db/listings/catalog.ts";
import { settingsRead } from "#db/settings/read.ts";
import { orderWidgetBody } from "#routes/assets.ts";
import { encodeBody } from "#routes/response.ts";
import { getDecimalPlaces } from "#shared/currency.ts";
import { parseEmbedHosts } from "#shared/embed-hosts.ts";
import {
  buildCatalog,
  resolveAllowOrigin,
  serializeCatalog,
} from "#shared/external-order.ts";
import { loadBookablePackages } from "./group-liveness.ts";

const JS_CONTENT_TYPE = "application/javascript; charset=utf-8";

/** Served when the system is disabled. Carries no listing data, so it is safe
 * to expose to any origin — the `*` lets the notice surface wherever the owner
 * placed the tag. `export {}` keeps it a module for consistency. */
const DISABLED_STUB =
  'console.warn("Chobble Tickets: the external order library is not enabled for this site.");\nexport {};\n';

/** Served to origins not on the embed-hosts allow-list: no catalog, no CORS
 * header (so a browser blocks it anyway), and a console notice for debugging. */
const DISALLOWED_STUB =
  'console.warn("Chobble Tickets: this site is not allowed to load the order library.");\nexport {};\n';

// Pre-encode the constant stub bodies once. Every embedded page fetches
// `/order.js`, and sites that did not finish setup often hit the disabled or
// denied stub. Encoding at module load avoids per-request work. The buffers
// are never mutated, so reusing them across responses is safe.
const DISABLED_STUB_BODY = encodeBody(DISABLED_STUB);
const DISALLOWED_STUB_BODY = encodeBody(DISALLOWED_STUB);

// Pre-encode to bytes: Bunny Edge intermittently fails to decode raw string
// bodies, so all text responses go out as Uint8Array (see encodeBody).
const jsResponse = (
  body: ArrayBuffer,
  headers: Record<string, string>,
): Response =>
  new Response(body, {
    headers: { "content-type": JS_CONTENT_TYPE, ...headers },
  });

/** Handle `GET /order.js`. */
export const handleOrderJs = async (request: Request): Promise<Response> => {
  if (!settingsRead.externalOrderEnabled) {
    return jsResponse(DISABLED_STUB_BODY, {
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
  }

  const allowOrigin = resolveAllowOrigin(
    request.headers.get("origin"),
    parseEmbedHosts(settingsRead.embedHosts),
  );
  // Disallowed (or missing) origin against a non-empty allow-list: do not build
  // or expose the catalog at all. Returning before the query keeps listing data
  // off denied or non-browser reads, because CORS only stops module evaluation.
  // It also avoids DB and decryption work for requests that can never use it.
  if (allowOrigin === null) {
    return jsResponse(DISALLOWED_STUB_BODY, { "cache-control": "no-store" });
  }

  // Parse the request URL once: it supplies both the catalog origin and the
  // `?debug=true` flag that turns on the widget's verbose console logging.
  const url = new URL(request.url);
  const currency = settingsRead.currency;
  const [listings, packageGroups] = await Promise.all([
    getCatalogListings(),
    loadBookablePackages(),
  ]);
  // Package bundles link to their group page. Their members keep independent
  // catalog entries.
  const packages = packageGroups.map(({ group }) => ({
    name: group.name,
    slug: group.slug,
  }));
  const catalog = buildCatalog({
    currency,
    debug: url.searchParams.get("debug") === "true",
    decimalPlaces: getDecimalPlaces(currency),
    listings,
    origin: url.origin,
    packages,
  });

  return jsResponse(
    encodeBody(`${serializeCatalog(catalog)}\n${orderWidgetBody()}`),
    {
      "access-control-allow-origin": allowOrigin,
      "cache-control": "no-store",
      "cross-origin-resource-policy": "cross-origin",
      vary: "Origin",
    },
  );
};
