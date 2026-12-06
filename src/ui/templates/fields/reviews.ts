// effects: pure
/** The review editor form: the reviewer, the optional score, the date, the words,
 *  and the optional public review address. */

import { CAPPED_REVIEW_FIELDS } from "#shared/records/review-form-fields.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getReviewForm = fieldsForm(CAPPED_REVIEW_FIELDS);
