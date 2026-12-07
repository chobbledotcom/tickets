// effects: pure
/** The review write rule, kept pure so both the form path and a direct test
 *  read the same decision without loading the database. */

import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import type { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { isRating } from "#shared/validation/rating.ts";
import { isWebAddress } from "#shared/validation/web-address.ts";

/** One review as a write carries it. The table module computes the URL
 *  index. */
export type ReviewInput = FieldsInput<typeof REVIEW_FIELDS> & {
  externalLink?: { externalId: string; sourceId: number };
  /** On update, null leaves the stored links alone. [] clears them. */
  items: readonly ItemLinkTarget[] | null;
};

/** One review before the rule checks its date. */
type UncheckedReview = Omit<ReviewInput, "date"> & { date: string };

export type ReviewRuleError =
  | "dateInvalid"
  | "nameRequired"
  | "ratingInvalid"
  | "textRequired"
  | "urlInvalid";

/* jscpd:ignore-start -- static data, not code */
/** The catalog key of the message for each rule error. */
export const REVIEW_ERROR_KEYS: Record<ReviewRuleError, string> = {
  dateInvalid: "reviews.error.date_invalid",
  nameRequired: "reviews.error.name_required",
  ratingInvalid: "reviews.error.rating_invalid",
  textRequired: "reviews.error.text_required",
  urlInvalid: "reviews.error.url_invalid",
};
/* jscpd:ignore-end */

/** The one review rule. The form checks the same facts first. The record's
 *  fields cap the length of each text before the rule runs. */
export const reviewRule = (
  input: UncheckedReview,
): Result<ReviewInput, ReviewRuleError> => {
  const name = input.name.trim();
  if (name === "") return errorResult("nameRequired");
  if (input.rating !== null && !isRating(input.rating)) {
    return errorResult("ratingInvalid");
  }
  const date = parseDateString(input.date);
  if (date === null) return errorResult("dateInvalid");
  const text = input.text.trim();
  if (text === "") return errorResult("textRequired");
  const url = input.url === null ? "" : input.url.trim();
  if (url !== "" && !isWebAddress(url)) return errorResult("urlInvalid");
  return okResult({
    date,
    ...(input.externalLink === undefined
      ? {}
      : { externalLink: input.externalLink }),
    items: input.items,
    name,
    rating: input.rating,
    text,
    url: url === "" ? null : url,
  });
};
