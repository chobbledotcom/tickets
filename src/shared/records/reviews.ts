/** The review record: the row the admin pages and the public page read, and
 *  the one write rule both admin doors share. */

import {
  deleteReview,
  getAllReviews,
  getReviewById,
  reviewWrites,
} from "#db/reviews.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { CAPPED_REVIEW_FIELDS } from "#shared/records/review-form-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { indexedResultWrites } from "#shared/rest/record-command.ts";
import { errorResult } from "#shared/result.ts";
import {
  type ReviewInput,
  type ReviewRuleError,
  reviewRule,
} from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";

/* jscpd:ignore-start -- static data, not code */
const REVIEW_ERROR_KEYS: Record<ReviewRuleError, string> = {
  dateInvalid: "reviews.error.date_invalid",
  nameRequired: "reviews.error.name_required",
  ratingInvalid: "reviews.error.rating_invalid",
  textRequired: "reviews.error.text_required",
  urlInvalid: "reviews.error.url_invalid",
};
/* jscpd:ignore-end */

const rule = (input: ReviewInput) => {
  const result = reviewRule(input);
  return result.ok ? result : errorResult(t(REVIEW_ERROR_KEYS[result.error]));
};

export const reviewRecord = defineNamedRowRecord<
  RecordShapeOf<Review, ReviewInput>
>()({
  activityName: "Review",
  api: ADMIN_API_RESOURCES.reviews,
  fields: CAPPED_REVIEW_FIELDS,
  getAll: getAllReviews,
  load: getReviewById,
  nameLabel: "reviews.field.name",
  rule,
  surface: { deleteDestination: "reviewDelete", list: "siteReviews" },
  write: indexedResultWrites(reviewWrites, {
    destroy: (review) => deleteReview(review.id),
    message: (error) =>
      error === "itemsMissing"
        ? t("reviews.error.items_missing")
        : t("reviews.error.url_taken"),
    takenKey: "reviews.error.url_taken",
    transaction: "own",
  }),
});
