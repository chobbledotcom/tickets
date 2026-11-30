// effects: pure
/** The review write rule, kept pure so both the form path and a direct test
 *  read the same decision without loading the database. */

import type { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import type { FieldsInput } from "#shared/rest/field-specs.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { parseDateString } from "#shared/validation/date-string.ts";
import { checkedName } from "#shared/validation/name.ts";
import { isRating } from "#shared/validation/rating.ts";
import { isWebAddress } from "#shared/validation/web-address.ts";

/** One review as a write carries it. The table module computes the URL
 *  index. */
export type ReviewInput = FieldsInput<typeof REVIEW_FIELDS>;

/** One review before the rule checks its date. */
type UncheckedReview = Omit<ReviewInput, "date"> & { date: string };

export type ReviewRuleError =
  | "dateInvalid"
  | "nameRequired"
  | "nameTooLong"
  | "ratingInvalid"
  | "textRequired"
  | "textTooLong"
  | "urlInvalid"
  | "urlTooLong";

export type ReviewRuleLimits = {
  name: number;
  text: number;
};

const urlError = (url: string, max: number): ReviewRuleError | null => {
  if (url.length > max) return "urlTooLong";
  return isWebAddress(url) ? null : "urlInvalid";
};

/** The one review rule. The form checks the same facts first. This keeps both
 *  admin doors and a later import to the same limits. */
export const reviewRule = (
  input: UncheckedReview,
  limits: ReviewRuleLimits,
): Result<ReviewInput, ReviewRuleError> => {
  const name = checkedName<ReviewRuleError>(input.name, "nameRequired", {
    error: "nameTooLong",
    length: limits.name,
  });
  if (!name.ok) return errorResult(name.error);
  if (input.rating !== null && !isRating(input.rating)) {
    return errorResult("ratingInvalid");
  }
  const date = parseDateString(input.date);
  if (date === null) return errorResult("dateInvalid");
  const text = input.text.trim();
  if (text === "") return errorResult("textRequired");
  if (text.length > limits.text) return errorResult("textTooLong");
  const url = input.url === null ? "" : input.url.trim();
  const problem = url === "" ? null : urlError(url, limits.text);
  if (problem !== null) return errorResult(problem);
  return okResult({
    date,
    name: name.value,
    rating: input.rating,
    text,
    url: url === "" ? null : url,
  });
};
