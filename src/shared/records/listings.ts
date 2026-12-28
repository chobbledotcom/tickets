/**
 * The listing record: its table, its one write rule, and its lifecycle hooks.
 * The HTML form routes and the JSON API both read this declaration. Each door
 * supplies its own join writes as a per-call plan.
 */

import {
  type ListingRangeState,
  nextFixedDailyDuration,
} from "#booking/span-rules.ts";
import { recomputeListingBookingRanges } from "#db/attendees/update.ts";
import { syncListingPrices } from "#db/listing-price-sync.ts";
import {
  allListingsPart,
  checkReservedListingDay,
  getAllListings,
  getListingWithCount,
  getListingWithCountPrimary,
  listingWithCountPart,
} from "#db/listings/records.ts";
import { queryOneOn } from "#db/on-tx.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  performListingDelete,
  refuseUndatedListingSwitch,
  validateListingInput,
} from "#shared/listings-actions.ts";
import {
  LISTING_FIELDS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordRule, RecordShapeOf } from "#shared/rest/record.ts";
import { ruleFromValidator } from "#shared/rest/record-command.ts";
import type { Listing, ListingWithCount } from "#types";

/** The recurring plan that the saved row will hold. A save with
 *  Subscriptions off leaves the plan out, and the row keeps the stored one. */
const savedListingInput = (
  input: ListingInput,
  stored: Listing | null,
): ListingInput =>
  stored === null
    ? input
    : {
        ...input,
        recurringInterval: input.recurringInterval ?? stored.recurringInterval,
        recurringPrice: input.recurringPrice ?? stored.recurringPrice,
      };

/** Judge the row as the save leaves it, and write the input as it came. */
const listingRule: RecordRule<ListingInput, Listing> = (input, stored) =>
  ruleFromValidator<ListingInput, Listing>((_, id) =>
    validateListingInput(savedListingInput(input, stored), id),
  )(input, stored);

export const listingRecord = defineNamedRowRecord<
  RecordShapeOf<Listing, ListingInput, ListingWithCount, ListingRangeState>
>()({
  afterCommit: syncListingPrices,
  afterWrite: async (tx, id, input, previous) => {
    if (previous === null) return;
    const date = requireValue(
      input.date,
      "A listing edit must include the date field.",
    );
    await checkReservedListingDay(tx, id, date);
    const days = nextFixedDailyDuration(previous, input);
    if (days !== null) await recomputeListingBookingRanges(id, days, tx);
  },
  allPart: allListingsPart,
  api: ADMIN_API_RESOURCES.listings,
  // The listing delete, deactivate, and reactivate routes are staff-only, the
  // same audience the dashboard's lifecycle controls declare.
  checkTx: refuseUndatedListingSwitch,
  deleteRow: async (listing) => {
    const refusal = await performListingDelete(listing);
    return refusal === null
      ? { kind: "deleted" }
      : { kind: "refused", message: refusal };
  },
  fields: LISTING_FIELDS,
  getAll: getAllListings,
  linkActivityToRow: true,
  load: getListingWithCount,
  loadAfterWrite: getListingWithCountPrimary,
  logAfterCommit: true,
  nameLabel: "listings_table.name_label",
  onePart: listingWithCountPart,
  readState: (tx, id) =>
    queryOneOn(
      records.listings
        .byId(id)
        .pick("customisableDays", "durationDays", "listingType"),
      tx,
    ),
  rule: listingRule,
  surface: { deleteDestination: "listingDelete", list: "listings" },
  table: tables.listings,
});
