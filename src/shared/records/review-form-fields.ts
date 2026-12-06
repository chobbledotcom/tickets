// effects: pure
/** The review fields with the cap of the text's form box. The base list stays
 *  pure, so the cap that reads the environment lives here. */

import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { REVIEW_FIELDS } from "#shared/records/review-fields.ts";

const withTextCap = <Field extends (typeof REVIEW_FIELDS)[number]>(
  field: Field,
) => (field.key === "text" ? { ...field, max: MAX_TEXTAREA_LENGTH } : field);

export const CAPPED_REVIEW_FIELDS = [
  withTextCap(REVIEW_FIELDS[0]),
  withTextCap(REVIEW_FIELDS[1]),
  withTextCap(REVIEW_FIELDS[2]),
  withTextCap(REVIEW_FIELDS[3]),
  withTextCap(REVIEW_FIELDS[4]),
] as const;
