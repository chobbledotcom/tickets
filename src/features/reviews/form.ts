// effects: pure
/** The review editor form: the reviewer, the optional score, the date, the words,
 *  and the optional public review address. */

import { fieldsForm } from "#templates/fields/record-fields.ts";
import { REVIEW_FIELDS } from "./fields.ts";

export const getReviewForm = fieldsForm(REVIEW_FIELDS);
