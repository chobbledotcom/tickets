// effects: pure
/** The review wire shapes: one review row, its links, and the two write
 *  bodies. The resource table and the review routes read them from here. */

import * as v from "valibot";
import {
  ReviewItemRefSchema,
  ReviewItemRefsRow,
} from "#shared/admin-api/item-links.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import {
  type ApiBody,
  apiBodyPair,
  sameViews,
} from "#shared/rest/api-body-fields.ts";
import type { WriteBody } from "#shared/rest/crud-api-types.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import {
  NullableStringSchema,
  stringFields,
} from "#shared/validation/string.ts";
import { REVIEW_FIELDS } from "./fields.ts";
import type { ReviewInput } from "./rule.ts";
import type { Review } from "./types.ts";

/** One review as the admin API answers with it: the decrypted row, its links,
 *  and the server-owned id. */
export const ReviewRowSchema = v.looseObject({
  rating: v.nullable(v.number()),
  ...stringFields("date", "name", "text"),
  ...ReviewItemRefsRow,
  url: NullableStringSchema,
});

export const ReviewListSchema = v.looseObject({
  external_ids_enabled: v.optional(v.boolean()),
  reviews: v.array(ReviewRowSchema),
});

/** Tell owners when the site accepts external IDs on reviews. */
export const reviewListExtras = (
  owner: boolean,
  externalSources: boolean,
): { external_ids_enabled?: true } =>
  owner && externalSources ? { external_ids_enabled: true } : {};

const itemsField = sameViews(
  v.optional(v.array(ReviewItemRefSchema, "items must be an array")),
);

const reviewBodies = apiBodyPair(
  {
    ...apiFieldsOf(REVIEW_FIELDS),
    items: itemsField,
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

export type CreateReviewBody = ApiBody<typeof CreateReviewBodySchema>;
export type ParsedCreateReviewBody = WriteBody<typeof CreateReviewBodySchema>;
export type ParsedUpdateReviewBody = WriteBody<typeof UpdateReviewBodySchema>;

/** Build the create input from one validated wire body and its link targets. */
export const createReviewInput = (
  body: ParsedCreateReviewBody,
  items: readonly ItemLinkTarget[],
): ReviewInput => ({
  date: body.date,
  items,
  name: body.name,
  rating: body.rating ?? null,
  text: body.text,
  url: body.url ?? null,
});

/** Build the update input from one validated wire body and its stored row. An
 *  absent field keeps the stored value, including links when items is null. */
export const updateReviewInput = (
  body: ParsedUpdateReviewBody,
  existing: Review,
  items: readonly ItemLinkTarget[] | null,
): ReviewInput => ({
  date: body.date ?? parseDateStringOrThrow(existing.date, "date"),
  items,
  name: body.name ?? existing.name,
  rating: body.rating === undefined ? existing.rating : body.rating,
  text: body.text ?? existing.text,
  url: body.url === undefined ? existing.url : body.url,
});
