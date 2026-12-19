/**
 * Public `/news` — the news list and the single post pages.
 *
 * Gate order matters, exactly like `/page/:slug`: `requirePublicSite` runs
 * FIRST. A disabled site then redirects to the admin login without leaking
 * whether any posts (or a given post id) exist. The list 404s when there are
 * no posts at all. The nav only links `/news` once one exists. A link we
 * render must never 404.
 */

import { getNewsPostBySlugIndex, newsPostCards } from "#db/news-posts.ts";
import { settingsRead } from "#db/settings/read.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { newsListPage, newsPostPage } from "#templates/public/news.tsx";
import { publicNavProps } from "./site-nav.ts";
import { publicSlugRoute } from "./site-page.ts";
import { verifiedPageRead } from "./verified-page-read.ts";

const readNewsIndex = verifiedPageRead(1, async () => {
  const cards = newsPostCards();
  const nav = await publicNavProps(null, {
    content: settingsRead.newsIntroText,
    onNewsPage: true,
    pageReads: cards.reads,
  });
  return { nav, posts: await cards.open() };
});

const handleNewsList = async (): Promise<Response> => {
  const { nav, posts } = await readNewsIndex(PUBLIC_PAGES.news.path);
  if (posts.length === 0) return notFoundResponse();
  return htmlResponse(
    newsListPage(
      posts,
      nav,
      settingsRead.websiteTitle,
      settingsRead.newsIntroText,
    ),
  );
};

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
