// effects: pure
/** The category fields. The stored row, the write input, and the table
 *  columns derive from this one list. The category pages supply the slug,
 *  parent, and order outside the shared field list. */

import type { BlindIndex } from "#crypto/sealed.ts";
import type { FormField } from "#shared/rest/field-specs.ts";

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
] as const satisfies readonly FormField[];
/* jscpd:ignore-end */

/**
 * Category create/update input (camelCase).
 *
 * @unread-fields schema-driven: table.insert and table.update read each field
 * by its camelCase column key at run time.
 */
export interface CategoryInput {
  description: string;
  /** The listing links an edit submits. An absent set leaves the links alone. */
  listingIds?: readonly number[] | undefined;
  name: string;
  /** `null` places the category at the top level. */
  parentCategoryId: number | null;
  slug: string;
  slugIndex: BlindIndex;
  sortOrder: number;
}
