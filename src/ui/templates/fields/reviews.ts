// effects: pure
/** The review editor form: the reviewer, the optional score, the date, the words,
 *  and the optional public review address. */

import { REVIEW_FIELDS } from "#shared/records/review-fields.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getReviewForm = fieldsForm(REVIEW_FIELDS);
