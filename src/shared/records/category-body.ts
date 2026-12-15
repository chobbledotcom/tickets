// effects: pure
/** The category admin API wire shapes: one category row, and the create and
 *  update bodies. The field views come from {@link CATEGORY_FIELDS}. The
 *  parent id, linked listing ids, and update slug sit beside that list. */

import * as v from "valibot";
import { CATEGORY_FIELDS } from "#shared/records/category-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  idListField,
  idRow,
  sameViews,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";

const categoryBodies = apiBodyPair(
  {
    ...apiFieldsOf(CATEGORY_FIELDS),
    group_ids: idListField("group_ids"),
    listing_ids: idListField("listing_ids"),
    parent_category_id: sameViews(
      v.optional(
        v.nullable(
          positiveIntegerSchema(
            "parent_category_id must be a positive integer or null",
          ),
        ),
      ),
    ),
  },
  { updateOnly: UPDATE_SLUG_FIELD },
);

/** One category as the admin API answers with it. Holds the stored fields
 *  without the blind slug index, plus its ordered linked listing and group ids. */
export const CategoryRowSchema = idRow({
  ...v.entriesFromList(["description", "name", "slug"], v.string()),
  group_ids: v.array(v.number()),
  listing_ids: v.array(v.number()),
  parent_category_id: v.nullable(v.number()),
});

/** The write bodies, fields, and feature of the categories resource. */
export const categoryApi = {
  createBodySchema: categoryBodies.create,
  feature: "categories",
  fields: CATEGORY_FIELDS,
  updateBodySchema: categoryBodies.update,
} as const;

export type CreateCategoryBody = ApiBody<typeof categoryBodies.create>;
/** @unread-fields dynamic-read: sluggedBodyMappers reads slug from the body. */
export type UpdateCategoryBody = ApiBody<typeof categoryBodies.update>;
export type AdminApiCategory = v.InferOutput<typeof CategoryRowSchema>;
