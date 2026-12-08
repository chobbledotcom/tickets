// effects: pure
/** The category fields. The stored row, the write input, and the table
 *  columns derive from this one list. The category pages supply the slug and
 *  parent outside the shared field list. */

import type { FieldsInput, FormField } from "#shared/rest/field-specs.ts";

/* jscpd:ignore-start -- a list of field records, not code */
export const CATEGORY_FIELDS = [
  {
    header: "common.name",
    key: "name",
    kind: "name",
    label: "fields.category.name",
    required: true,
  },
  {
    header: "common.description",
    key: "description",
    kind: "privateText",
    label: "fields.category.description",
    markdown: true,
    required: false,
  },
  {
    default: 0,
    header: "categories.form.order",
    hint: "categories.form.order_hint",
    key: "sortOrder",
    kind: "count",
    label: "categories.form.order",
    min: 0,
  },
] as const satisfies readonly FormField[];
/* jscpd:ignore-end */

/** Category create and update input (camelCase). */
export interface CategoryInput extends FieldsInput<typeof CATEGORY_FIELDS> {
  /** The listing links an edit submits. An absent set leaves the links alone. */
  listingIds?: readonly number[] | undefined;
  /** `null` places the category at the top level. */
  parentCategoryId: number | null;
  slug: string;
}
