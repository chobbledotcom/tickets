// effects: pure
/** Category admin forms. The create form carries the shared fields. The edit
 *  form adds the slug. The parent selector sits outside the shared form. */

import { CATEGORY_FIELDS } from "#shared/records/category-fields.ts";
import { sluggedFieldsForms } from "#templates/fields/record-fields.ts";

export const categoryForms = sluggedFieldsForms(CATEGORY_FIELDS);
