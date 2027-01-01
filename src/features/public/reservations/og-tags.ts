// effects: pure
/** OpenGraph head tags for a public listing page. */

import { compact } from "#fp";
import { escapeHtml } from "#jsx/escape-html.ts";
import { getImageProxyUrl } from "#shared/images/proxy-url.ts";
import { getRequestBaseUrl } from "#shared/request/context.ts";
import type { ItemImageColumns } from "#types";

/** OpenGraph meta tags for a public listing page. */
export const buildOgTags = (
  listing: {
    name: string;
    description?: string | null | undefined;
    image_alt_text?: string | undefined;
    slug: string;
    image_url: string;
  },
  baseUrl: string,
): string =>
  compact([
    `<meta property="og:title" content="${escapeHtml(listing.name)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeHtml(baseUrl)}/ticket/${escapeHtml(
      listing.slug,
    )}">`,
    listing.description
      ? `<meta property="og:description" content="${escapeHtml(
          listing.description,
        )}">`
      : null,
    listing.image_url
      ? `<meta property="og:image" content="${escapeHtml(baseUrl)}${escapeHtml(
          getImageProxyUrl(listing.image_url),
        )}">`
      : null,
    listing.image_url && listing.image_alt_text
      ? `<meta property="og:image:alt" content="${escapeHtml(
          listing.image_alt_text,
        )}">`
      : null,
  ]).join("\n");

/** Build the OG head extra for the ticket page from its header bits.
 * Returns `undefined` when there is no header image, name, or base url to tag
 * from. */
export const ticketPageHeadExtra = (
  headerImage: ItemImageColumns | null,
  headerName: string | undefined,
  headerDescription: string | null | undefined,
  slugs: string[],
): string | undefined => {
  const baseUrl = getRequestBaseUrl();
  if (!headerImage || !headerName || !baseUrl) return;
  return buildOgTags(
    {
      description: headerDescription,
      image_alt_text: headerImage.imageAltText,
      image_url: headerImage.imageUrl,
      name: headerName,
      slug: slugs.join("+"),
    },
    baseUrl,
  );
};
