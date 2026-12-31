// effects: pure

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatDateLongLabel } from "#shared/dates/labels.ts";
import { renderPageMarkdown } from "#shared/markdown/index.ts";
import { CARD_GRID_CLASS, cardInner } from "#templates/components/card.tsx";
import { seoContentPage } from "#templates/public/content-page.tsx";
import {
  PublicImageGallery,
  type PublicNavProps,
  publicIntroPage,
  renderListingImage,
} from "#templates/public/shared.tsx";
import type { NewsPost, NewsPostCard } from "#types";

/** One post on the /news list: the shared Card wrapped in a link. */
const newsCard = (post: NewsPostCard): string =>
  `<a class="card news-card" href="/news/${escapeHtml(post.slug)}">
      ${cardInner({
        detailHtml: post.snippet
          ? `<span class="news-card-snippet">${escapeHtml(post.snippet)}</span>`
          : "",
        imageHtml: renderListingImage(post, "card-image", { thumb: true }),
        name: post.name,
      })}
    </a>`;

/** The /news list page — every post, newest first, no pagination. */
export const newsListPage = (
  posts: NewsPostCard[],
  nav: PublicNavProps,
  websiteTitle: string,
  introText: string,
): string =>
  publicIntroPage(
    t("nav.public.news"),
    websiteTitle,
    nav,
    introText,
  )(
    <div class={CARD_GRID_CLASS}>
      <Raw html={posts.map(newsCard).join("")} />
    </div>,
  );

/** Passes `showHeading: false` so the heading and date sit inside `.prose` as
 * part of the article instead of page chrome. */
export const newsPostPage = seoContentPage<NewsPost>(
  { showHeading: false },
  (post, images) => (
    <div class="prose">
      <h1>{post.name}</h1>
      <p class="news-post-date">
        <em>{formatDateLongLabel(post.created)}</em>
      </p>
      <PublicImageGallery images={images} />
      {post.content && <Raw html={renderPageMarkdown(post.content)} />}
    </div>
  ),
);
