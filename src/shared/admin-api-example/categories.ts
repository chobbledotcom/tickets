/** The example bodies of the categories resource. */

import type {
  AdminApiCategory,
  CreateCategoryBody,
  UpdateCategoryBody,
} from "#shared/records/category-body.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";

/* jscpd:ignore-start -- static admin API doc examples */
export const CATEGORY_DOCS = {
  createBody: {
    description: "Hands-on classes and studio sessions.",
    name: "Workshops",
    sort_order: 1,
  } satisfies CreateCategoryBody,
  deleteBody: { confirm_identifier: "Workshops" } satisfies DeleteBody,
  example: {
    description: "Hands-on classes and studio sessions.",
    id: 4,
    listing_ids: [],
    name: "Workshops",
    parent_category_id: null,
    slug: "workshops",
    sort_order: 1,
  } satisfies AdminApiCategory,
  updateBody: {
    name: "Workshops (Updated)",
    sort_order: 2,
  } satisfies UpdateCategoryBody,
};
/* jscpd:ignore-end */
