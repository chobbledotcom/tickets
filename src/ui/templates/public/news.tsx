// effects: pure
/**
 * Public news templates for `/news` and `/news/:slug`. The list shows newest
 * first with one shared Card per post (name, snippet, first image). The post
 * page renders SEO meta, a CSS-only image gallery, and the markdown body.
 *
 * The gallery is pure CSS: each image adds a hidden radio, a full-size image,
 * and a thumbnail `<label>`. The stylesheet shows only the checked radio's
 * full image (first-checked by default) at full content width. Thumbs wrap in
 * a flex row of up to five below. Clicking a thumb re-checks its radio and
 * swaps the main image without JavaScript.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatDateLongLabel } from "#shared/date-labels.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { CARD_GRID_CLASS, cardInner } from "#templates/components/card.tsx";
import type { NewsPost, NewsPostCard } from "#types";
import { seoContentPage } from "./content-page.tsx";
import {
  PublicImageGallery,
  type PublicNavProps,
  publicPage,
  renderListingImage,
} from "./shared.tsx";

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
): string => {
  const newsTitle = t("nav.public.news");
  const title = websiteTitle ? `${newsTitle} - ${websiteTitle}` : newsTitle;
  return publicPage(
    title,
    websiteTitle,
    nav,
  )(
    <div class={CARD_GRID_CLASS}>
      <Raw html={posts.map(newsCard).join("")} />
    </div>,
  );
};

/** The /news/:slug post page: SEO meta (like site pages) and one `.prose`
 * block. The block combines the title, published date (date only, in italics),
 * image gallery, and markdown body. The heading and date read as part of the
 * article instead of page chrome. The shared shell renders no `<h1>`
 * (`showHeading: false`). This page supplies it inside the prose. */
export const newsPostPage = seoContentPage<NewsPost>(
  { showHeading: false },
  (post, images) => (
    <div class="prose">
      <h1>{post.name}</h1>
      <p class="news-post-date">
        <em>{formatDateLongLabel(post.created)}</em>
      </p>
      <PublicImageGallery images={images} />
      {post.content && <Raw html={renderMarkdown(post.content)} />}
    </div>
  ),
);
