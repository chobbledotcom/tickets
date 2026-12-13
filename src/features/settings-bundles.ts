/**
 * Per-request settings pre-load bundles.
 *
 * The pre-routing pipeline reads settings before the lazy router resolves a
 * handler, so the load is keyed off the path *prefix* (pure, import-free).
 * `settingsForPath` always unions the prefix bundle with INFRA_SETTINGS, so
 * the declaration in `app/prefixes.ts` lists only the *extra* keys a route
 * reads beyond infra. The whole set is fetched in one `WHERE key IN (...)`
 * query.
 */

import { CONFIG_KEYS } from "#db/settings.ts";
import { ALL_SNAPSHOT_SETTINGS } from "./app/prefix-setting-keys.ts";
import { prefixSettings } from "./app/prefixes.ts";

/** Extract first path segment for O(1) prefix dispatch */
export const getPrefix = (path: string): string => {
  const i = path.indexOf("/", 1);
  return i === -1 ? path.slice(1) : path.slice(1, i);
};

/** Settings that the system page layout needs before a route can run. */
export const SYSTEM_LAYOUT_SETTINGS = [
  CONFIG_KEYS.THEME,
  CONFIG_KEYS.UNDERLINE_LINKS,
  CONFIG_KEYS.HEADER_IMAGE_URL,
  CONFIG_KEYS.SITE_FOOTER,
] as const;

/**
 * Keys every request needs regardless of route. Unconditional code reads these
 * entries: domain resolution, routing gates, error `Layout`, CSP rebuild,
 * session auth, and PII decryption. Listing-default resolution also runs at the
 * cache layer on any route that loads a listing.
 */
/* jscpd:ignore-start -- declarative infra settings key list */
const INFRA_SETTINGS: readonly string[] = [
  CONFIG_KEYS.LISTING_DEFAULTS,
  CONFIG_KEYS.ENABLED_FEATURES,
  // The CSP rebuild reads the saved flag that says the custom CSS loads
  // Bunny's fonts. The flag is scanned when the CSS is saved (see
  // bunny-fonts.ts).
  CONFIG_KEYS.CUSTOM_CSS_BUNNY_FONTS,
  CONFIG_KEYS.CUSTOM_DOMAIN,
  CONFIG_KEYS.CUSTOM_DOMAIN_LAST_VALIDATED,
  CONFIG_KEYS.BUNNY_SUBDOMAIN,
  CONFIG_KEYS.SETUP_COMPLETE,
  CONFIG_KEYS.SHOW_PUBLIC_API,
  ...SYSTEM_LAYOUT_SETTINGS,
  CONFIG_KEYS.CHOBBLE_CREDIT_ON_SITE,
  CONFIG_KEYS.PAYMENT_PROVIDER,
  CONFIG_KEYS.SQUARE_SANDBOX,
  CONFIG_KEYS.AUTO_PURGE_ORPHANS,
  CONFIG_KEYS.ORPHAN_PURGE_RETENTION,
  CONFIG_KEYS.PUBLIC_KEY,
  CONFIG_KEYS.WRAPPED_PRIVATE_KEY,
];
/* jscpd:ignore-end */

/** Settings to pre-load for a path: infra ∪ the prefix's bundle. An
 * unlisted prefix falls back to the full snapshot. */
export const settingsForPath = (path: string): readonly string[] => {
  const prefix = getPrefix(path);
  const bundle = Object.hasOwn(prefixSettings, prefix)
    ? prefixSettings[prefix]
    : undefined;
  // The missing-page check skips its lookup while no redirect exists, and it
  // can run on any path.
  return [
    ...INFRA_SETTINGS,
    CONFIG_KEYS.REDIRECT_COUNT,
    ...(bundle ?? ALL_SNAPSHOT_SETTINGS),
  ];
};
