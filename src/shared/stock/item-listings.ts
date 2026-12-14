// effects: pure
/** The rules and wire shapes of stock item listing links. One stock item can
 *  fulfill multiple listings, each with its own required quantity. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { KitItemSummary } from "#shared/stock/accessories.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import {
  PositiveWholeNumber,
  parseAttachLinkBody,
  quantityExceedsUnit,
  readOptionalQuantityField,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";
import { parseSignedInt } from "#shared/validation/number.ts";

/** Why a stock item listing link command writes nothing. */
export type StockItemListingFailure =
  | "item_retired"
  | "listing_already_attached"
  | "listing_missing"
  | "listing_quantity_unit"
  | "notFound";

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a listing link command writes nothing. */
export const STOCK_ITEM_LISTING_FAILURE_STATUS = {
  item_retired: 409,
  listing_already_attached: 409,
  listing_missing: 400,
  listing_quantity_unit: 400,
  notFound: 404,
} as const satisfies Record<StockItemListingFailure, number>;
/* jscpd:ignore-end */

/** One item-to-listing link as the admin API answers with it. */
export const StockItemListingRowSchema = v.object({
  listing_id: PositiveWholeNumber,
  quantity_required: PositiveWholeNumber,
  stock_item_id: PositiveWholeNumber,
});

/** The body of a request that links a listing to a stock item. */
export const AttachItemListingBodySchema = v.object({
  listing_id: PositiveWholeNumber,
  quantity_required: v.optional(PositiveWholeNumber, UNIT_QUANTITY),
});

/** The body of a request that updates the required quantity of a listing link. */
export const UpdateItemListingBodySchema = v.object({
  quantity_required: PositiveWholeNumber,
});

/** Shared Admin API child contract for parent-to-listing link endpoints. */
export const listingLinkChildApi = <RowSchema extends v.GenericSchema>(
  rowSchema: RowSchema,
): {
  readonly createBodySchema: typeof AttachItemListingBodySchema;
  readonly idParam: "listingId";
  readonly path: "listings";
  readonly responseSchema: v.LooseObjectSchema<
    { readonly listing: RowSchema },
    undefined
  >;
  readonly updateBodySchema: typeof UpdateItemListingBodySchema;
} => ({
  createBodySchema: AttachItemListingBodySchema,
  idParam: "listingId",
  path: "listings",
  responseSchema: v.looseObject({ listing: rowSchema }),
  updateBodySchema: UpdateItemListingBodySchema,
});

/** Use the API rules for the selected record and the optional quantity. */
export const readLinkTargetForm =
  <Missing extends string>(field: string, missing: Missing) =>
  (
    form: FormParams,
  ): Result<
    { readonly id: number; readonly quantityRequired: number },
    Missing | "quantity_invalid"
  > => {
    const parsed = parseAttachLinkBody(
      AttachItemListingBodySchema,
      {
        listing_id: parseSignedInt(form.getString(field)),
        quantity_required: readOptionalQuantityField(form),
      },
      missing,
    );
    return parsed.ok
      ? okResult({
          id: parsed.value.listing_id,
          quantityRequired: parsed.value.quantity_required,
        })
      : parsed;
  };

/** Why updating an existing listing link is refused, or null when permitted. */
export const updateItemListingRefusalOrNull = (facts: {
  readonly item: Pick<KitItemSummary, "trackingMode">;
  readonly quantityRequired: number;
}): StockItemListingFailure | null =>
  quantityExceedsUnit(facts.item.trackingMode, facts.quantityRequired)
    ? "listing_quantity_unit"
    : null;

/** Why linking `listing` to `item` is refused, or null when permitted. */
export const attachItemListingRefusalOrNull = (facts: {
  readonly alreadyAttached: boolean;
  readonly item: Pick<KitItemSummary, "status" | "trackingMode">;
  readonly quantityRequired: number;
}): StockItemListingFailure | null => {
  if (facts.alreadyAttached) return "listing_already_attached";
  if (STOCK_ITEM_MACHINE.deletable(facts.item)) return "item_retired";
  return updateItemListingRefusalOrNull(facts);
};

/** The listings not yet linked to this stock item. */
export const attachableListingChoices = <
  Listing extends { readonly id: number },
>(
  listings: readonly Listing[],
  linkedListingIds: ReadonlySet<number>,
): Listing[] => listings.filter((listing) => !linkedListingIds.has(listing.id));

/** Reverse chronological attachable listings not already present in `linked`. */
export const attachableListingChoicesFor = <
  Listing extends { readonly id: number },
>(
  allListings: readonly Listing[] | undefined,
  linked: readonly { readonly listingId: number }[],
): Listing[] =>
  allListings
    ? attachableListingChoices(
        allListings.toReversed(),
        new Set(linked.map((link) => link.listingId)),
      )
    : [];
