/** Public `/reviews` — customer reviews in one masonry page.
 *
 *  The route runs behind the public-site gate. When the Reviews feature is off,
 *  the page answers 404. A direct link then never shows a page the owner hid. A
 *  site with no saved reviews answers 404 too. The nav link and the sitemap
 *  entry appear only while the page has something to show. */

import { settingsRead } from "#db/settings/read.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import { publicIndex } from "#features/public/public-index.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { getIframeMode } from "#shared/request-context.ts";
import { reviewCards } from "./db.ts";
import { reviewsPage } from "./public-templates.tsx";

const reviewIndex = publicIndex("reviews", reviewCards, reviewsPage);

const handleReviews = () =>
  settingsRead.reviewsEnabled && !getIframeMode()
    ? reviewIndex()
    : notFoundResponse();

/** Route `/reviews` requests (public-site gate first, then the page switch). */
export const routeReviews = createRouter(
  defineRoutes({
    [PUBLIC_PAGES.reviews.get]: () => requirePublicSite(handleReviews),
  }),
);
