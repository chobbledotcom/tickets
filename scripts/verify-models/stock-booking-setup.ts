/** Shared fixture setup for stock-booking verification models. */

import { hmacHash } from "#crypto/hashing.ts";
import { createListing } from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { transitionStockAllocations } from "#db/stock/allocation-transitions.ts";
import { addItem, addLocation } from "#scripts/verify-models/stock-fixtures.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockAllocationEvent } from "#shared/stock/machines.ts";
import { createAttendeeOrThrow } from "#test-utils/db-helpers/attendee-atomic-create.ts";
import { testListingInput } from "#test-utils/factories.ts";

/** Build a listing write payload with its deterministic slug hash. */
export const sluggedListingInput = async (
  slug: string,
  overrides?: Parameters<typeof testListingInput>[0],
) => ({
  ...testListingInput({ name: slug, ...overrides }),
  slug,
  slugIndex: await hmacHash(slug),
});

type DailyListingSpec = {
  readonly customisableDays: boolean;
  readonly durationDays: number;
  readonly name: string;
  readonly slug: string;
};

/** Build a daily hire listing payload for booking and allocation models. */
export const dailyListingInput = (spec: DailyListingSpec) =>
  sluggedListingInput(spec.slug, {
    bookableDays: [...VALID_DAY_NAMES],
    customisableDays: spec.customisableDays,
    durationDays: spec.durationDays,
    listingType: "daily",
    maxAttendees: 10,
    name: spec.name,
  });

/** Seed a site, a serialized unit `TENT-01`, and one daily hire listing. */
export const seedDailyStockRoom = async (spec: DailyListingSpec) => {
  const home = await addLocation("SITE", "");
  const unit = await addItem("TENT-01", home.id);
  const listing = await createListing(await dailyListingInput(spec));
  return { homeId: home.id, listingId: listing.id, unitId: unit.id };
};

/** Book one admin daily slot and return both attendee and booking-line ids. */
export const bookDailySlot = async (
  listingId: number,
  spec: {
    readonly date: string;
    readonly durationDays: number;
    readonly name: string;
  },
): Promise<{ readonly attendeeId: number; readonly bookingId: number }> => {
  const attendee = await createAttendeeOrThrow({
    allowOverbook: true,
    bookings: [
      {
        date: spec.date,
        durationDays: spec.durationDays,
        listingId,
        quantity: 1,
      },
    ],
    email: `${spec.name}@example.test`,
    name: spec.name,
    source: "admin",
  });
  const [rows] = await readBatchPrimary([
    from(tables.listing_attendees)
      .where({ attendeeId: attendee.id })
      .pick("id"),
  ]);
  return {
    attendeeId: attendee.id,
    bookingId: requireValue(rows[0], "Missing booking row").id,
  };
};

/** Send one allocation transition event to a single target row. */
export const transitionOneAllocation = (
  id: number,
  revision: number,
  event: StockAllocationEvent,
) =>
  transitionStockAllocations({
    event,
    targets: [{ id, revision }],
  });
