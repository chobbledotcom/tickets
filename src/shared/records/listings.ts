/**
 * The listing record: its table, its one write rule, and its lifecycle hooks.
 * The HTML form routes and the JSON API both read this declaration. Each door
 * supplies its own join writes as a per-call plan.
 */

import { recomputeListingBookingRanges } from "#db/attendees/update.ts";
import type { TxScope } from "#db/client.ts";
import { syncListingPrices } from "#db/listing-price-sync.ts";
import {
  getAllListings,
  getListingWithCount,
  getListingWithCountPrimary,
} from "#db/listings/records.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { firstRowOn } from "#db/stock/tx-writes.ts";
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
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordRule, RecordShapeOf } from "#shared/rest/record.ts";
import { ruleFromValidator } from "#shared/rest/record-command.ts";
import { nextFixedDailyDuration } from "#shared/stock/forecast/listing-schedule.ts";
import type { Listing, ListingWithCount } from "#types";

type ListingRangeState = Pick<
  Listing,
  "customisableDays" | "durationDays" | "listingType"
>;

const readListingRangeStateTx = (
  tx: TxScope,
  id: number,
): Promise<ListingRangeState | undefined> =>
  firstRowOn(
    tx,
    records.listings
      .byId(id)
      .pick("customisableDays", "durationDays", "listingType"),
  );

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
  RecordShapeOf<
    Listing,
    ListingInput,
    ListingWithCount,
    ListingRangeState | undefined
  >
>()({
  afterCommit: syncListingPrices,
  afterWrite: async (tx, id, input, previous) => {
    if (!previous) return;
    const nextDuration = nextFixedDailyDuration(previous, input);
    if (nextDuration !== null) {
      await recomputeListingBookingRanges(id, nextDuration, tx);
    }
  },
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
  readState: readListingRangeStateTx,
  rule: listingRule,
  surface: { deleteDestination: "listingDelete", list: "listings" },
  table: tables.listings,
});
