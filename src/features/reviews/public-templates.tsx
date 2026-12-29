// effects: pure
/** The public reviews page: the shared public shell around the reviews body. */

import { t } from "#i18n";
import {
  type PublicNavProps,
  publicIntroPage,
} from "#templates/public/shared.tsx";
import { reviewsBody } from "./public-body.tsx";
import { reviewLabels } from "./public-labels.ts";
import type { Review } from "./types.ts";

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
