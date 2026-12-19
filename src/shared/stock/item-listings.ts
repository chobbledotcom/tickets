// effects: pure
/** A listing can require units from a pool or a specific item. */

import * as v from "valibot";
import type { FormParams } from "#shared/form-data.ts";
import { okResult, type Result } from "#shared/result.ts";
import type { KitItemSummary } from "#shared/stock/accessories.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_POOL_LISTING_FAILURE_STATUS } from "#shared/stock/pools.ts";
import {
  AttachLinkQuantitySchema,
  PositiveWholeNumber,
  parseAttachLinkBody,
  quantityExceedsUnit,
  readOptionalQuantityField,
  StockLinkQuantitySchema,
} from "#shared/stock/primitives.ts";
import { parseSignedInt } from "#shared/validation/number.ts";

/* jscpd:ignore-start -- static data, not code */
/** The HTTP status of each reason that a listing link command writes nothing. */
export const STOCK_ITEM_LISTING_FAILURE_STATUS = {
  ...STOCK_POOL_LISTING_FAILURE_STATUS,
  item_retired: 409,
  listing_quantity_unit: 400,
} as const;
/* jscpd:ignore-end */

export type StockItemListingFailure =
  keyof typeof STOCK_ITEM_LISTING_FAILURE_STATUS;

/** A stored link can exceed the limit for new writes. */
const listingFields = {
  listing_id: PositiveWholeNumber,
  quantity_required: PositiveWholeNumber,
};

export const StockPoolListingRowSchema = v.object({
  ...listingFields,
  pool_id: PositiveWholeNumber,
});

export const StockItemListingRowSchema = v.object({
  ...listingFields,
  stock_item_id: PositiveWholeNumber,
});

/** The request to link a listing to an item or pool. */
export const AttachItemListingBodySchema = v.object({
  listing_id: PositiveWholeNumber,
  quantity_required: AttachLinkQuantitySchema,
});

/** The body of a request that updates the required quantity of a listing link. */
export const UpdateItemListingBodySchema = v.object({
  quantity_required: StockLinkQuantitySchema,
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
