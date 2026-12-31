/**
 * Public `/news` — the news list and the single post pages.
 *
 * Gate order matters, exactly like `/page/:slug`: `requirePublicSite` runs
 * FIRST. A disabled site then redirects to the admin login without leaking
 * whether any posts (or a given post id) exist. The list 404s when there are
 * no posts at all. The nav only links `/news` once one exists. A link we
 * render must never 404.
 */

import { createRouter, defineRoutes } from "#features/http/router.ts";
import { publicIndex } from "#features/public/public-index.ts";
import { publicSlugRoute } from "#features/site-pages/public-routes.ts";
import { PUBLIC_PAGES } from "#shared/public/pages.ts";
import { requirePublicSite } from "#shared/public/site.ts";
import { getNewsPostBySlugIndex, newsPostCards } from "./db.ts";
import { newsListPage, newsPostPage } from "./public-templates.tsx";

const handleNewsList = publicIndex("news", newsPostCards, newsListPage);

/** Route `/news` requests (public-site gate first, then the read). */
export const routeNews = createRouter(
  defineRoutes({
    [PUBLIC_PAGES.news.get]: () => requirePublicSite(handleNewsList),
    [PUBLIC_PAGES.newsPost.get]: publicSlugRoute({
      find: getNewsPostBySlugIndex,
      kind: "news",
      navTargetFor: () => null,
      render: newsPostPage,
    }),
  }),
);
