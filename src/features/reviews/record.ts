/** The review record: the row the admin pages and the public page read, and
 *  the one write rule both admin doors share. */

import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { indexedResultWrites } from "#shared/rest/record-command.ts";
import { errorResult } from "#shared/result.ts";
import {
  deleteReview,
  getAllReviews,
  getReviewById,
  type ReviewWriteError,
  reviewCards,
  reviewWrites,
} from "./db.ts";
import { REVIEW_FIELDS } from "./fields.ts";
import { type ReviewInput, type ReviewRuleError, reviewRule } from "./rule.ts";
import type { Review } from "./types.ts";

/* jscpd:ignore-start -- static data, not code */
const REVIEW_ERROR_KEYS: Record<ReviewRuleError, string> = {
  dateInvalid: "reviews.error.date_invalid",
  nameRequired: "reviews.error.name_required",
  ratingInvalid: "reviews.error.rating_invalid",
  textRequired: "reviews.error.text_required",
  urlInvalid: "reviews.error.url_invalid",
};
/* jscpd:ignore-end */

const writeError = (error: ReviewWriteError | "notFound"): string => {
  switch (error) {
    case "externalIdTaken":
      return "This source already links that external id to a record.";
    case "externalSourceMissing":
      return "Unknown external source";
    case "itemsMissing":
      return t("reviews.error.items_missing");
    default:
      return t("reviews.error.url_taken");
  }
};

const rule = (input: ReviewInput) => {
  const result = reviewRule(input);
  return result.ok ? result : errorResult(t(REVIEW_ERROR_KEYS[result.error]));
};

export const reviewRecord = defineNamedRowRecord<
  RecordShapeOf<Review, ReviewInput>
>()({
  activityName: "Review",
  allPart: reviewCards,
  api: ADMIN_API_RESOURCES.reviews,
  fields: REVIEW_FIELDS,
  getAll: getAllReviews,
  load: getReviewById,
  nameLabel: "reviews.field.name",
  onePart: records.reviews.onePart,
  rule,
  surface: { deleteDestination: "reviewDelete", list: "siteReviews" },
  table: tables.reviews,
  write: indexedResultWrites(reviewWrites, {
    destroy: (review) => deleteReview(review.id),
    message: writeError,
    takenKey: "reviews.error.url_taken",
    transaction: "own",
  }),
});
