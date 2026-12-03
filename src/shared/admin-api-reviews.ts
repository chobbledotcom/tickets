// effects: pure
/** The review wire shapes: one review row, its links, and the two write
 *  bodies. The resource table and the review routes read them from here. */

import * as v from "valibot";
import { ItemRefSchema, ItemRefsRow } from "#shared/admin-api-item-links.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import {
  apiBodyPair,
  dateField,
  sameViews,
  textField,
} from "#shared/rest/api-body-fields.ts";
import { reviewRule } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";
import {
  NullableStringSchema,
  OptionalNullableStringSchema,
  stringFields,
} from "#shared/validation/string.ts";

/** One review as the admin API answers with it: the decrypted row, its links,
 *  and the server-owned id. */
export const ReviewRowSchema = v.looseObject({
  rating: v.nullable(v.number()),
  ...stringFields("date", "name", "text"),
  ...ItemRefsRow,
  url: NullableStringSchema,
});

const ratingField = sameViews(
  v.optional(v.nullable(v.number("rating must be a number"))),
);

const itemsField = sameViews(
  v.optional(v.array(ItemRefSchema, "items must be an array")),
);

const reviewBodies = apiBodyPair(
  {
    date: dateField("date"),
    items: itemsField,
    name: textField("name", "Reviewer name is required"),
    rating: ratingField,
    text: textField("text", "Review text is required"),
    url: sameViews(OptionalNullableStringSchema),
  },
  {
    createOnly: {
      external_id: v.optional(v.string("external_id must be text")),
      external_source_id: v.optional(
        v.number("external_source_id must be a number"),
      ),
    },
  },
);

export const CreateReviewBodySchema = reviewBodies.create;
export const UpdateReviewBodySchema = reviewBodies.update;

export type CreateReviewBody = v.InferOutput<typeof CreateReviewBodySchema>;
export type UpdateReviewBody = v.InferOutput<typeof UpdateReviewBodySchema>;

/** Build the create input from one wire body and its link targets. */
export const createReviewInput = (
  body: CreateReviewBody,
  items: readonly ItemLinkTarget[],
) =>
  reviewRule({
    date: body.date,
    items,
    name: body.name,
    rating: body.rating ?? null,
    text: body.text,
    url: body.url ?? null,
  });

/** Build the update input from one wire body and its stored row. An absent
 *  field keeps the stored value, including links when items is null. */
export const updateReviewInput = (
  body: UpdateReviewBody,
  existing: Review,
  items: readonly ItemLinkTarget[] | null,
) =>
  reviewRule({
    date: body.date ?? existing.date,
    items,
    name: body.name ?? existing.name,
    rating: body.rating === undefined ? existing.rating : body.rating,
    text: body.text ?? existing.text,
    url: body.url === undefined ? existing.url : body.url,
  });
