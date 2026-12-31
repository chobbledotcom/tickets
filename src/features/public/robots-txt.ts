/** The robots.txt body, read from the site's own state.
 *
 *  The public site feature decides which pages a crawler can read. While it
 *  is off, only the listings pages are open, and the file names no sitemap.
 *  Once it is on, every page the site serves is open, and the file points at
 *  the site's sitemap. The private areas lean on their noindex headers and
 *  their auth. The file names no path for a crawler to probe. */

import { isMissingSettingsTableError } from "#db/migrations/errors.ts";
import { settings } from "#db/settings.ts";
import {
  loadPublicDomain,
  publicCacheResponse,
} from "#features/http/public-origin.ts";
import { TEXT } from "#shared/content-types.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

const PRIVATE_ROBOTS_TXT = "User-agent: *\nAllow: /listings/\nDisallow: /\n";

const PUBLIC_ROBOTS_TXT = "User-agent: *\nAllow: /\n";

const resolveRobotsTxtBody = async (request: Request): Promise<string> => {
  try {
    await settings.loadKeys([CONFIG_KEYS.ENABLED_FEATURES]);
    if (!settings.features.site) return PRIVATE_ROBOTS_TXT;
    const domain = await loadPublicDomain(new URL(request.url).hostname);
    return `${PUBLIC_ROBOTS_TXT}Sitemap: https://${domain}/sitemap.xml\n`;
  } catch (error) {
    // A site before setup has no settings table, so the feature cannot be
    // on and the default body is the answer. Every other failure stays loud.
    if (!isMissingSettingsTableError(error)) throw error;
    return PRIVATE_ROBOTS_TXT;
  }
};

/** Serve robots.txt from the site's own state. The static path serves before
 *  the request's settings load, so the body decision loads its own keys: both
 *  fresh and declared. The cache is short, because the body follows a
 *  setting an operator can flip. */
export const handleRobotsTxt = async (request: Request): Promise<Response> =>
  publicCacheResponse(await resolveRobotsTxtBody(request), TEXT);
