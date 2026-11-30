// effects: pure
/** The review write rule, kept pure so both the form path and a direct test
 *  read the same decision without loading the database. */

import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";

/** One review as a form and a write carry it. The URL index is computed by
 *  the table module, and the linked items are stored beside the row. */
export type ReviewInput = {
  date: string;
  items: readonly ItemLinkTarget[];
  name: string;
  rating: number | null;
  text: string;
  url: string | null;
};

export type ReviewRuleError =
  | "dateInvalid"
  | "nameRequired"
  | "ratingInvalid"
  | "textRequired"
  | "urlInvalid";

const urlError = (url: string): ReviewRuleError | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? null
      : "urlInvalid";
  } catch {
    return "urlInvalid";
  }
};

const validRating = (rating: number): boolean =>
  Number.isInteger(rating) && rating >= 1 && rating <= 5;

/** The one review rule. The form checks the same facts first. The record's
 *  fields cap the length of each text before the rule runs. */
export const reviewRule = (
  input: ReviewInput,
): Result<ReviewInput, ReviewRuleError> => {
  const name = input.name.trim();
  if (name === "") return errorResult("nameRequired");
  if (input.rating !== null && !validRating(input.rating)) {
    return errorResult("ratingInvalid");
  }
  if (!isIsoDate(input.date)) return errorResult("dateInvalid");
  const text = input.text.trim();
  if (text === "") return errorResult("textRequired");
  const url = input.url === null ? "" : input.url.trim();
  const problem = url === "" ? null : urlError(url);
  if (problem !== null) return errorResult(problem);
  return okResult({
    date: input.date,
    items: input.items,
    name,
    rating: input.rating,
    text,
    url: url === "" ? null : url,
  });
};
