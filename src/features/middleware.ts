/**
 * Middleware functions for request processing
 */

import { settingsRead } from "#db/settings/read.ts";
import { guideVideoOrigins } from "#features/guide/video.ts";
import { currentGuideVideos } from "#features/guide/videos.ts";
import { BUNNY_FONTS_ORIGIN } from "#features/public/bunny-fonts.ts";
import { encodeBody } from "#features/response.ts";
import { compact } from "#fp";
import { ASSET_CDN_ORIGIN } from "#shared/asset-paths.ts";
import { SLUG_PATTERN } from "#shared/booking-embed.ts";
import { PRIVATE_NO_STORE } from "#shared/cache-headers.ts";
import {
  getEmbedHosts,
  isBotpoisonEnabled,
  isSecureMode,
} from "#shared/config.ts";
import { buildFrameAncestors } from "#shared/embed-hosts.ts";
import { paymentProviderUsesSandbox } from "#shared/payment-provider-status.ts";
import { providerCheckoutFormOrigins } from "#shared/payment-providers.ts";
import { getEmbedFrameOrigins } from "#shared/request-context.ts";
import type { PaymentProviderType } from "#types";

/**
 * Security headers for all responses
 */
const BASE_SECURITY_HEADERS: Record<string, string> = {
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

/** Payment config for CSP header construction */
export type PaymentCspConfig = {
  provider: PaymentProviderType | null;
  sandbox?: boolean | undefined;
};

const buildStyleDirective = (
  assetCdnOrigin: string | null,
  bunnyFonts: boolean,
): string | null => {
  if (!assetCdnOrigin && !bunnyFonts) return null;
  const styleSources = compact([
    "'self'",
    assetCdnOrigin,
    ...(bunnyFonts ? [BUNNY_FONTS_ORIGIN] : []),
  ]);
  return `style-src ${styleSources.join(" ")}`;
};

/**
 * An embeddable page omits frame-ancestors here. `applySecurityHeaders` adds it
 * when embed host restrictions are configured.
 *
 * Every provider redirects server-side and embeds no SDK, so form-action is the
 * only directive that names provider hosts.
 */
export const buildCspHeader = (
  embeddable: boolean,
  payment?: PaymentCspConfig,
  botpoisonEnabled = false,
  assetCdnOrigin: string | null = ASSET_CDN_ORIGIN,
  bunnyFonts = false,
  guideOrigins: readonly string[] = guideVideoOrigins(currentGuideVideos()),
  embedFrameOrigins: readonly string[] = [],
): string => {
  // The buyer's form posts straight to the provider's hosted checkout, so the
  // policy must name that provider's origins or the browser blocks the
  // redirect. The registry declares them, so a new provider cannot reach here
  // and silently get a policy that blocks its own checkout.
  const provider = payment?.provider ?? null;
  const checkoutOrigins =
    provider === null
      ? []
      : providerCheckoutFormOrigins(provider, payment?.sandbox === true);
  const frameSources =
    assetCdnOrigin || embedFrameOrigins.length > 0
      ? compact(["'self'", assetCdnOrigin, ...embedFrameOrigins])
      : [];

  return compact([
    embeddable ? null : "frame-ancestors 'none'",
    "default-src 'self'",
    `img-src ${["'self'", "https://tile.openstreetmap.org", ...guideOrigins].join(" ")}`,
    "base-uri 'self'",
    "object-src 'none'",
    assetCdnOrigin ? `script-src 'self' ${assetCdnOrigin}` : null,
    frameSources.length > 0 ? `frame-src ${frameSources.join(" ")}` : null,
    // The admin guide modal plays the CDN-hosted MP4. Its origin can differ from
    // the asset origin, and a site with no published videos names no extra host.
    guideOrigins.length > 0 ? `media-src ${guideOrigins.join(" ")}` : null,
    buildStyleDirective(assetCdnOrigin, bunnyFonts),
    bunnyFonts ? `font-src 'self' ${BUNNY_FONTS_ORIGIN}` : null,
    botpoisonEnabled ? "connect-src 'self' https://api.botpoison.com" : null,
    ["form-action 'self'", ...checkoutOrigins].join(" "),
  ]).join("; ");
};

/**
 * Get security headers for a response
 */
export const getSecurityHeaders = (
  path: string,
  csp = buildCspHeader(EMBEDDABLE_PATH.test(path)),
): Record<string, string> => {
  const embeddable = EMBEDDABLE_PATH.test(path);
  // The indexability read sits behind the path check. A path the public site
  // never serves (a static asset, an admin page) skips it. The custom-CSS
  // read in applySecurityHeaders has no such gate: every page the layout
  // renders links /custom.css, so every routed response needs the same rule.
  const indexable =
    embeddable || (PUBLIC_SITE_PATH.test(path) && settingsRead.features.site);
  return {
    ...BASE_SECURITY_HEADERS,
    ...(!embeddable && { "x-frame-options": "DENY" }),
    ...(indexable && { "x-robots-tag": "index, follow" }),
    ...(isSecureMode() && {
      "strict-transport-security":
        "max-age=63072000; includeSubDomains; preload",
    }),
    "content-security-policy": csp,
  };
};

/** Matches /ticket/ with one or more slugs separated by +. Only a public
 *  ticket page is embeddable. Paths are normalized to strip trailing
 *  slashes. */
export const EMBEDDABLE_PATH = new RegExp(
  `^/ticket/${SLUG_PATTERN}(?:\\+${SLUG_PATTERN})*$`,
);

/** The paths the public site serves when its feature is on. They are the
 *  home page, the listings page, the terms, the news pages, the custom
 *  pages, the contact page, and the order page. The x-robots-tag follows
 *  this list. A new public page joins this list to be indexable. Only one
 *  visitor-facing page the site feature serves matches. The paths are
 *  normalized to strip trailing slashes. */
export const PUBLIC_SITE_PATH = new RegExp(
  `^(?:/|/listings|/category/${SLUG_PATTERN}|/terms|/contact|/order|/news(?:/${SLUG_PATTERN})?|/page/${SLUG_PATTERN})$`,
);

/**
 * Create Content-Type rejection response
 */
export const contentTypeRejectionResponse = (): Response =>
  new Response(encodeBody("Bad Request: Invalid Content-Type"), {
    headers: {
      "content-type": "text/plain",
      // The rejection names no page, so its robots tag never depends on the
      // public site feature.
      ...getSecurityHeaders("/bad-content-type"),
    },
    status: 400,
  });

/** Tracking parameters added by social media and ad platforms */
const TRACKING_PARAMS = [
  "fbclid",
  "gclid",
  "gad_source",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
];

/** Check if a query parameter key is a tracking parameter */
const isTrackingParam = (key: string): boolean => TRACKING_PARAMS.includes(key);

/**
 * Get clean URL path with tracking parameters stripped.
 * Returns the clean path (keeping other query params), or null if unchanged.
 */
export const getCleanUrl = (url: URL): string | null => {
  if (!url.searchParams.keys().some(isTrackingParam)) return null;

  const clean = new URLSearchParams(
    [...url.searchParams.entries()].filter(([key]) => !isTrackingParam(key)),
  );
  const search = clean.toString();
  return search ? `${url.pathname}?${search}` : url.pathname;
};

/**
 * Apply security headers to a response.
 * Mutates headers in-place to avoid re-reading the response body, which
 * intermittently fails with "error decoding response body" on Bunny Edge.
 * For embeddable pages, fetches embed host restrictions and adds frame-ancestors.
 * Adds Cache-Control: private, no-store to dynamic responses (those without
 * an explicit cache-control header) to prevent CDN caching issues.
 */
export const applySecurityHeaders = async (
  response: Response,
  path: string,
): Promise<Response> => {
  const embeddable = EMBEDDABLE_PATH.test(path);
  const provider = settingsRead.paymentProvider;
  const sandbox = provider !== null && paymentProviderUsesSandbox(provider);
  // Every page the layout renders links /custom.css, so the policy must
  // follow the stylesheet's saved flag on every routed response. The flag is
  // computed when the CSS was saved. The read is the cached snapshot, never a
  // query of its own.
  const baseCsp = buildCspHeader(
    embeddable,
    { provider, sandbox },
    isBotpoisonEnabled(),
    ASSET_CDN_ORIGIN,
    settingsRead.customCssBunnyFonts,
    undefined,
    getEmbedFrameOrigins(),
  );
  const frameAncestors = embeddable
    ? buildFrameAncestors(await getEmbedHosts())
    : null;
  const csp = frameAncestors ? `${frameAncestors}; ${baseCsp}` : baseCsp;
  const securityHeaders = getSecurityHeaders(path, csp);

  // Check before setting security headers (they do not include cache-control)
  const hasCacheControl = response.headers.has("cache-control");

  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value);
  }

  // A public page that did not answer 2xx is not an indexable page. An
  // unknown slug, an unconfigured page, or a redirect must not claim
  // index, follow.
  if (response.status < 200 || response.status >= 300) {
    response.headers.set("x-robots-tag", "noindex, nofollow");
  }

  // Override x-robots-tag for hidden listings (signal header set by route handlers)
  if (response.headers.has("x-robots-noindex")) {
    response.headers.set("x-robots-tag", "noindex, nofollow");
    response.headers.delete("x-robots-noindex");
  }

  // Prevent CDN from caching dynamic responses — static assets already set
  // their own cache-control (for example, "public, max-age=31536000, immutable")
  if (!hasCacheControl) {
    response.headers.set("cache-control", PRIVATE_NO_STORE);
  }

  return response;
};

/** A handler's cache policy cannot make an admin API response cacheable. */
export const applyAdminApiCacheHeaders = (
  response: Response,
  path: string,
): void => {
  if (!path.startsWith("/api/admin/")) return;
  response.headers.set("cache-control", PRIVATE_NO_STORE);
  response.headers.set("cdn-cache-control", "no-store");
};
