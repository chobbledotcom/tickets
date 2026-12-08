// effects: pure
/** The category admin API wire shapes: one category row, and the create and
 *  update bodies. The field views come from {@link CATEGORY_FIELDS}. The
 *  parent id, linked listing ids, and update slug sit beside that list. */

import * as v from "valibot";
import { CATEGORY_FIELDS } from "#shared/records/category-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  fieldViews,
  idListField,
  idRow,
  sameViews,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";

const fieldApiViews = apiFieldsOf(CATEGORY_FIELDS);

const categoryBodies = apiBodyPair(
  {
    ...fieldApiViews,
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

/** One category as the admin API answers with it: the stored row fields
 *  (without the blind slug index) plus its ordered linked listing ids. */
export const CategoryRowSchema = idRow({
  ...fieldViews(fieldApiViews, "create"),
  listing_ids: v.array(v.number()),
  parent_category_id: v.nullable(v.number()),
  slug: v.string(),
});

/** The write bodies and the feature of the categories resource. */
export const categoryApi = {
  createBodySchema: categoryBodies.create,
  feature: "categories",
  updateBodySchema: categoryBodies.update,
} as const;

export type CreateCategoryBody = ApiBody<typeof categoryBodies.create>;
/** @unread-fields dynamic-read: sluggedBodyMappers reads slug by key off the JSON body record. */
export type UpdateCategoryBody = ApiBody<typeof categoryBodies.update>;
/** @unread-fields external-output: jsonResponse serialises the complete category row. */
export type AdminApiCategory = v.InferOutput<typeof CategoryRowSchema>;
