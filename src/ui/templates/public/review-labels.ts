// effects: pure
/** The words a review card shows. The reviews page and the linked-review
 *  section on a product or content page share them. */

import { t } from "#i18n";
import { formatMonthYearShortLabel } from "#shared/date-labels.ts";
import type { ReviewsLabels } from "./reviews-body.tsx";

export const reviewLabels = (): ReviewsLabels => ({
  date: formatMonthYearShortLabel,
  rating: (rating: number) => t("common.review_rating", { rating }),
  viewOnGoogle: t("common.view_on_google"),
  viewReview: t("common.view_review"),
});
