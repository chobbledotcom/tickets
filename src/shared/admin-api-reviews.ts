// effects: pure
/** The review wire shapes: one review row, its links, and the two write
 *  bodies. The resource table and the review routes read them from here. */

import * as v from "valibot";
import {
  ItemRefSchema,
  ItemRefsRow,
  NullableString,
} from "#shared/admin-api-item-links.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import {
  apiBodyPair,
  dateField,
  textField,
} from "#shared/rest/api-body-fields.ts";
import { reviewRule } from "#shared/reviews/rule.ts";
import type { Review } from "#shared/reviews/types.ts";
import { OptionalNullableStringSchema } from "#shared/validation/string.ts";

/** One review as the admin API answers with it: the decrypted row, its links,
 *  and the server-owned id. */
export const ReviewRowSchema = v.looseObject({
  date: v.string(),
  ...ItemRefsRow,
  name: v.string(),
  rating: v.nullable(v.number()),
  text: v.string(),
  url: NullableString,
});

const optionalNullableNumber = (message: string) =>
  v.optional(v.nullable(v.number(message)));

const ratingField = {
  create: optionalNullableNumber("rating must be a number"),
  update: optionalNullableNumber("rating must be a number"),
};

const itemsField = {
  create: v.optional(v.array(ItemRefSchema, "items must be an array")),
  update: v.optional(v.array(ItemRefSchema, "items must be an array")),
};

const reviewBodies = apiBodyPair({
  date: dateField("date"),
  items: itemsField,
  name: textField("name", "Reviewer name is required"),
  rating: ratingField,
  text: textField("text", "Review text is required"),
  url: {
    create: OptionalNullableStringSchema,
    update: OptionalNullableStringSchema,
  },
});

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

/** Build the update input from one wire body, its stored row, and its links.
 *  An absent field keeps the stored value. */
export const updateReviewInput = (
  body: UpdateReviewBody,
  existing: Review,
  items: readonly ItemLinkTarget[],
) =>
  createReviewInput(
    {
      date: body.date ?? existing.date,
      name: body.name ?? existing.name,
      rating: body.rating === undefined ? existing.rating : body.rating,
      text: body.text ?? existing.text,
      url: body.url === undefined ? existing.url : body.url,
    },
    items,
  );
