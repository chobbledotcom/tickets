// effects: pure
/** The wire shape of a record link: the kind of record and its id. Images,
 *  reviews, and the link options endpoint share it. */

import * as v from "valibot";
import {
  type ItemLinkTarget,
  type ItemLinkType,
  ItemLinkTypeSchema,
  isReviewItemLinkType,
  itemLinkTargets,
  type ReviewItemLinkType,
  ReviewItemLinkTypeSchema,
} from "#shared/item-links/target.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";

const itemRefSchemaFor = <const Kinds extends readonly [string, ...string[]]>(
  kinds: Kinds,
) => {
  const refusal = `Each link needs an item_type of ${kinds.join(", ")}, and a whole item_id`;
  return v.object({
    item_id: positiveIntegerSchema(refusal),
    item_type: v.picklist(kinds, refusal),
  });
};

/** One record an image link points at. */
export const ItemRefSchema = itemRefSchemaFor(ItemLinkTypeSchema.options);

/** One record a review link points at (public catalog and site records only). */
export const ReviewItemRefSchema = itemRefSchemaFor(
  ReviewItemLinkTypeSchema.options,
);

export type WireItem = v.InferOutput<typeof ItemRefSchema>;

/** One link option the admin can pick. */
export const ItemLinkOptionSchema = v.object({
  active: v.boolean(),
  id: v.number(),
  label: v.string(),
  type: ItemLinkTypeSchema,
});

/** The list answer the item-links endpoint sends. */
export const ItemLinksAnswerSchema = v.looseObject({
  "item-links": v.array(ItemLinkOptionSchema),
});

/** The id and links every image row answers with. */
export const ItemRefsRow = {
  id: v.number(),
  items: v.array(ItemRefSchema),
};

/** The id and links every review row answers with. */
export const ReviewItemRefsRow = {
  id: v.number(),
  items: v.array(ReviewItemRefSchema),
};

/** One record link as the wire carries it. */
const wireItemRef = (
  id: number,
  itemType: ItemLinkType,
): { item_id: number; item_type: ItemLinkType } => ({
  item_id: id,
  item_type: itemType,
});

/** Map source links into the wire shape, with one id and type accessor. */
export const wireItemRefs = <T>(
  items: readonly T[],
  id: (item: T) => number,
  type: (item: T) => ItemLinkType,
) => items.map((item) => wireItemRef(id(item), type(item)));

/** Map link targets into the wire shape. */
export const wireItemTargets = (targets: readonly ItemLinkTarget[]) =>
  targets.map(({ id, kind }) => wireItemRef(id, kind));

/** Map link targets into the review wire shape (public kinds only). */
export const wireReviewItemTargets = (
  targets: readonly ItemLinkTarget[],
): { item_id: number; item_type: ReviewItemLinkType }[] =>
  targets.flatMap(({ id, kind }) =>
    isReviewItemLinkType(kind) ? [{ item_id: id, item_type: kind }] : [],
  );

/** The link target one wire item names. */
export const itemTargetOf = (item: {
  readonly item_id: number;
  readonly item_type: ItemLinkType;
}): ItemLinkTarget => itemLinkTargets.of(item.item_type)(item.item_id);
