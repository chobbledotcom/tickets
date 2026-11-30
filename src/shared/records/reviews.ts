/** The review record: the row the admin pages and the public page read, and
 *  the one write rule both admin doors share. */

import {
  createReview,
  deleteReview,
  getAllReviews,
  getReviewById,
  updateReview,
} from "#db/reviews.ts";
import { t } from "#i18n";
import { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { removeRow, resultWrites } from "#shared/rest/record-command.ts";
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
  fields: REVIEW_FIELDS,
  getAll: getAllReviews,
  load: getReviewById,
  nameLabel: "reviews.field.name",
  rule,
  surface: { deleteDestination: "reviewDelete", list: "siteReviews" },
  write: resultWrites<Review, ReviewInput, "notFound" | "urlTaken">({
    create: createReview,
    message: () => t("reviews.error.url_taken"),
    notFound: "notFound",
    remove: removeRow((review) => deleteReview(review.id)),
    transaction: "own",
    update: updateReview,
  }),
});
