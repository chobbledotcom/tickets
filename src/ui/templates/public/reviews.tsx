// effects: pure
/** The public reviews page: the shared public shell around the reviews body. */

import { t } from "#i18n";
import type { Review } from "#shared/reviews/types.ts";
import { reviewLabels } from "./review-labels.ts";
import { reviewsBody } from "./reviews-body.tsx";
import {
  MarkdownProse,
  type PublicNavProps,
  publicPage,
  titleWithSiteName,
} from "./shared.tsx";

export const reviewsPage = (
  reviews: readonly Review[],
  nav: PublicNavProps,
  websiteTitle: string,
  introText?: string | null,
): string =>
  publicPage(
    titleWithSiteName(t("nav.public.reviews"), websiteTitle),
    websiteTitle,
    nav,
  )(
    <>
      {introText ? <MarkdownProse markdown={introText} /> : null}
      {reviewsBody(reviews, reviewLabels())}
    </>,
  );
