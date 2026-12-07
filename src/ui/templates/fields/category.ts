// effects: pure
/** Category admin forms. The create form carries the shared fields. The edit
 *  form adds the slug. Parent and order are page controls, read raw by the
 *  routes. */

import type { FormValues } from "#shared/forms/definition.ts";
import { CATEGORY_FIELDS } from "#shared/records/category-fields.ts";
import {
  fieldsFormFrom,
  fieldsToBoxes,
  withSlugAfterName,
} from "#templates/fields/record-fields.ts";

const categoryCreateFields = () => fieldsToBoxes(CATEGORY_FIELDS);

export const getCategoryCreateForm = fieldsFormFrom(categoryCreateFields);

/** The edit form: the create form with the slug after the name. */
const categoryEditFields = () =>
  withSlugAfterName(
    categoryCreateFields(),
    "The category form has no name box",
  );

export const getCategoryForm = fieldsFormFrom(categoryEditFields);

export type CategoryCreateFormValues = FormValues<
  ReturnType<typeof getCategoryCreateForm>
>;
export type CategoryFormValues = FormValues<ReturnType<typeof getCategoryForm>>;
