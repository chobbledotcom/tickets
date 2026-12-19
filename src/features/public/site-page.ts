/**
 * Public `/page/:slug` — a user-created content page.
 *
 * Gate order matters: `requirePublicSite` runs FIRST, before any slug lookup,
 * so a disabled site redirects to the admin login without leaking whether a
 * given slug exists. Then the page resolves by its blind index (one narrow
 * decrypted read) and renders with the recursive public nav anchored on it.
 * The deepest submenu level of the nav model IS the page's own children (N7).
 * One pure computation feeds both the nav and the body item list.
 */

import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import { settingsRead } from "#db/settings/read.ts";
import { getSitePageBySlugIndex } from "#db/site-pages.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import type { ReviewItemLinkType } from "#shared/item-links/target.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import type { Review } from "#shared/reviews/types.ts";
import { sitePageItemTargets } from "#shared/site-pages/target.ts";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import { sitePagePage } from "#templates/public/site-page.tsx";
import type { Image } from "#types";
import { loadPageMedia } from "./page-media.ts";
import { publicNavProps } from "./site-nav.ts";
import { applyNoindex } from "./types.ts";
import { verifiedPageRead } from "./verified-page-read.ts";

/** How a resolved content item is turned into its page markup. */
type ContentPageRender<T> = (
  item: T,
  images: Image[],
  nav: PublicNavProps,
  websiteTitle: string,
  reviews: readonly Review[],
) => string;

type ContentPage<T> = {
  find: (index: BlindIndex) => Promise<T | null>;
  kind: ReviewItemLinkType;
  navTargetFor: (item: T) => Parameters<typeof publicNavProps>[0];
  render: ContentPageRender<T>;
  noindexWhen?: (item: T) => boolean;
};

/** News and pages can share a slug. Each route keeps its own recent pages. */
export const publicSlugRoute = <
  T extends { id: number; content: string | null },
>({
  find,
  kind,
  navTargetFor,
  render,
  noindexWhen,
}: ContentPage<T>): ResponseHandler<
  [request: Request, params: { slug: string }]
> => {
  const lookup = verifiedPageRead(16, async (index: BlindIndex) => {
    const item = await find(index);
    if (!item) return null;
    const media = await loadPageMedia(
      { id: item.id, type: kind },
      (pageReads) =>
        publicNavProps(navTargetFor(item), {
          content: item.content,
          onNewsPage: kind === "news",
          pageReads,
        }),
    );
    return { item, ...media };
  });
  const handle = async (slug: string) => {
    const page = await lookup(await hmacHash(slug));
    if (!page) return notFoundResponse();
    const { item, galleryImages, nav, reviews } = page;
    const response = htmlResponse(
      render(item, galleryImages, nav, settingsRead.websiteTitle, reviews),
    );
    return noindexWhen?.(item) ? applyNoindex(response) : response;
  };
  return (_request, { slug }) => requirePublicSite(() => handle(slug));
};

/** Route `/page/*` requests (public-site gate first, then slug resolution). */
export const routeSitePage = createRouter(
  defineRoutes({
    [PUBLIC_PAGES.sitePage.get]: publicSlugRoute({
      find: getSitePageBySlugIndex,
      kind: "page",
      navTargetFor: (page) =>
        sitePageItemTargets.key(sitePageItemTargets.of("page")(page.id)),
      noindexWhen: (page) => page.hidden,
      render: sitePagePage,
    }),
  }),
);
