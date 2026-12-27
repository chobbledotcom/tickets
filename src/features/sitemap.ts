/** The /sitemap.xml document: the site's public, indexable URLs in one
 *  sitemaps.org 0.9 urlset. It lists the home page, the fixed pages that
 *  serve, every content page, and every news post. It also lists every
 *  listing and group whose /ticket page serves.
 *
 *  Every entry passes the same checks its public GET handler applies to a
 *  buyer, so the document names only pages that answer 200. The document
 *  carries no <lastmod>: no public page kind holds a timestamp that changes
 *  when the page's content changes. The static path serves before the
 *  request's settings load, so the handler reads its own keys, exactly like
 *  /robots.txt. */

import { cachedPart, combinePageParts, knownPart } from "#db/fill-together.ts";
import { sitemapListingsPart } from "#db/listings/catalog.ts";
import { isMissingSettingsTableError } from "#db/migrations/errors.ts";
import { settings } from "#db/settings.ts";
import { categoryLinksPart } from "#features/categories/db.ts";
import { newsPostSlugsPart } from "#features/news/db.ts";
import { loadGroupDirectory } from "#features/public/group-liveness.ts";
import {
  loadPublicDomain,
  PUBLIC_DOMAIN_SETTINGS_KEYS,
} from "#features/public-origin.ts";
import { encodeBody } from "#features/response.ts";
import { hasReviews, reviewsExistenceRead } from "#features/reviews/db.ts";
import { publicPageSlugsPart } from "#features/site-pages/db.ts";
import { publicListingsPageServes } from "#shared/public-listings-mode.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { SLUG_PARAM_SERVES } from "#shared/route-pattern.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { escapeXml } from "#shared/xml.ts";

const SITEMAP_CONTENT_TYPE = "application/xml";

/** The page settings keys the sitemap's reads need: the nav flags behind the
 *  fixed pages, and LISTING_DEFAULTS behind the catalog's inherited hidden
 *  flags. The static route serves before the request's settings load, so the
 *  handler declares them itself, exactly like /robots.txt. */
const SITEMAP_PAGE_SETTINGS_KEYS = [
  CONFIG_KEYS.ENABLED_FEATURES,
  CONFIG_KEYS.BUSINESS_EMAIL,
  CONFIG_KEYS.CONTACT_FORM_ENABLED,
  CONFIG_KEYS.CONTACT_PAGE_TEXT,
  CONFIG_KEYS.LISTING_DEFAULTS,
  CONFIG_KEYS.ORDER_ENABLED,
  CONFIG_KEYS.PUBLIC_LISTINGS_MODE,
  CONFIG_KEYS.REVIEWS_ENABLED,
  CONFIG_KEYS.TERMS_AND_CONDITIONS,
];

/** Every settings key the sitemap reads, including the domain keys behind its
 *  absolute URLs. */
const SITEMAP_SETTINGS_KEYS = [
  ...PUBLIC_DOMAIN_SETTINGS_KEYS,
  ...SITEMAP_PAGE_SETTINGS_KEYS,
];

/** The fixed pages a visitor can load, with the check each public GET handler
 *  applies. `/` and `/listings` serve behind the public-site gate the whole
 *  sitemap sits behind. The rest answer 404 when their handler's content
 *  check fails. Each is listed only while the check passes, and the flags
 *  are the ones the public nav renders its links from. /news joins them
 *  when the news list has a post to show. */
const fixedPublicPaths = (
  flags: {
    hasContact: boolean;
    hasOrder: boolean;
    hasTerms: boolean;
  },
  hasNews: boolean,
  hasReviews: boolean,
  listingsServes: boolean,
): string[] => {
  const served: [string, boolean][] = [
    [PUBLIC_PAGES.home.path, true],
    [PUBLIC_PAGES.listings.path, listingsServes],
    [PUBLIC_PAGES.terms.path, flags.hasTerms],
    [PUBLIC_PAGES.contact.path, flags.hasContact],
    [PUBLIC_PAGES.order.path, flags.hasOrder],
    [PUBLIC_PAGES.news.path, hasNews],
    [PUBLIC_PAGES.reviews.path, hasReviews],
  ];
  return served.filter(([, loads]) => loads).map(([path]) => path);
};

const urlEntry = (path: string, domain: string): string => {
  const loc = escapeXml(`https://${domain}${path}`);
  return `  <url><loc>${loc}</loc></url>`;
};

const sitemapLinks = () =>
  combinePageParts(
    {
      categories: categoryLinksPart(settings.features.categories),
      listings: sitemapListingsPart(),
      pages: publicPageSlugsPart(),
      posts: newsPostSlugsPart(),
      reviews: settings.reviewsEnabled
        ? cachedPart([reviewsExistenceRead], hasReviews)
        : knownPart(false),
    },
    (links) => links,
  );

/** A stored slug can fall outside the public router's accepted alphabet. */
const pathsFor = (prefix: string, rows: readonly { slug: string }[]) =>
  rows
    .filter(({ slug }) => SLUG_PARAM_SERVES.test(slug))
    .map(({ slug }) => `/${prefix}/${slug}`);

const publicPaths = async (): Promise<string[]> => {
  const {
    details: { listings, pages, posts, reviews, categories },
    groups,
  } = await loadGroupDirectory("all", sitemapLinks());
  // shared.tsx renders the public pages and must stay off the cold-start
  // path. The static sitemap route loads its nav flags only when it serves,
  // like every other public page defers it.
  const { navFlags } = await import("#templates/public/shared.tsx");
  return [
    ...fixedPublicPaths(
      navFlags(),
      posts.length > 0,
      reviews,
      publicListingsPageServes(
        settings.features.categories,
        settings.publicListingsMode,
      ),
    ),
    ...pathsFor("category", categories),
    ...pathsFor("page", pages),
    ...pathsFor("news", posts),
    ...pathsFor("ticket", listings),
    ...pathsFor("ticket", groups),
  ];
};

export const handleSitemapXml = async (request: Request): Promise<Response> => {
  // A site before setup has no settings table, so the feature cannot be on
  // and the 404 is the answer. Every other failure stays loud.
  try {
    await settings.loadKeys(SITEMAP_SETTINGS_KEYS);
  } catch (error) {
    if (!isMissingSettingsTableError(error)) throw error;
    return new Response("Not found", { status: 404 });
  }
  if (!settings.features.site) {
    return new Response("Not found", { status: 404 });
  }

  const domain = await loadPublicDomain(new URL(request.url).hostname);
  const paths = await publicPaths();
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map((path) => urlEntry(path, domain)),
    "</urlset>",
    "",
  ].join("\n");
  return new Response(encodeBody(body), {
    headers: { "content-type": SITEMAP_CONTENT_TYPE },
  });
};
