// effects: pure
/** The public reviews page: the shared public shell around the reviews body. */

import { t } from "#i18n";
import type { Review } from "#shared/reviews/types.ts";
import { reviewLabels } from "./review-labels.ts";
import { reviewsBody } from "./reviews-body.tsx";
import { type PublicNavProps, publicIntroPage } from "./shared.tsx";

export const reviewsPage = (
  reviews: readonly Review[],
  nav: PublicNavProps,
  websiteTitle: string,
  introText?: string | null,
): string =>
  publicIntroPage(
    t("nav.public.reviews"),
    websiteTitle,
    nav,
    introText,
  )(reviewsBody(reviews, reviewLabels()));
