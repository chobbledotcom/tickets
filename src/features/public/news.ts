/**
 * Public `/news` — the news list and the single post pages.
 *
 * Gate order matters, exactly like `/page/:slug`: `requirePublicSite` runs
 * FIRST. A disabled site then redirects to the admin login without leaking
 * whether any posts (or a given post id) exist. The list 404s when there are
 * no posts at all. The nav only links `/news` once one exists. A link we
 * render must never 404.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { getNewsPostBySlugIndex, getNewsPostCards } from "#db/news-posts.ts";
import { settingsRead } from "#db/settings/read.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { newsListPage, newsPostPage } from "#templates/public/news.tsx";
import { publicNavProps } from "./site-nav.ts";
import { publicSlugRoute, renderContentPage } from "./site-page.ts";

const handleNewsList = async (): Promise<Response> => {
  const [posts, nav] = await Promise.all([
    getNewsPostCards(),
    publicNavProps(null),
  ]);
  if (posts.length === 0) return notFoundResponse();
  await addPageImageUrls([settingsRead.newsIntroText, settingsRead.siteFooter]);
  return htmlResponse(
    newsListPage(
      posts,
      nav,
      settingsRead.websiteTitle,
      settingsRead.newsIntroText,
    ),
  );
};

const handleNewsPost = async (slug: string): Promise<Response> => {
  const post = await getNewsPostBySlugIndex(await hmacHash(slug));
  return renderContentPage(post, "news", () => null, newsPostPage);
};

/** Route `/news` requests (public-site gate first, then the read). */
export const routeNews = createRouter(
  defineRoutes({
    [PUBLIC_PAGES.news.get]: () => requirePublicSite(handleNewsList),
    [PUBLIC_PAGES.newsPost.get]: publicSlugRoute(handleNewsPost),
  }),
);
