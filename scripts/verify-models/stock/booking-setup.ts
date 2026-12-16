/** Shared fixture setup for stock-booking verification models. */

import { hmacHash } from "#crypto/hashing.ts";
import { setAdminFeatureEnabled } from "#db/admin-features.ts";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "#db/attendees/queries.ts";
import { queryAllPrimary } from "#db/client.ts";
import { createListing } from "#db/listings/records.ts";
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { transitionStockAllocations } from "#db/stock/allocations/transitions.ts";
import { addItem, addLocation } from "#scripts/verify-models/stock/fixtures.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import {
  applyAttendeeMerge,
  buildAttendeeMergeDiff,
} from "#shared/merge/attendee-merge.ts";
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
  await setAdminFeatureEnabled("warehouse", true);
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

export type LiveBookingRow = ListingAttendeeRow & { readonly id: number };

export const liveBookingRows = (attendeeId: number) =>
  queryAllPrimary<LiveBookingRow>(
    sql`SELECT id, ${LISTING_ATTENDEE_ROW_COLS} FROM listing_attendees WHERE attendee_id = ${attendeeId}`,
  );

export const blankAttendeePii = (name: string) => ({
  address: "",
  email: `${name}@example.test`,
  name,
  phone: "",
  special_instructions: "",
});

/** Merge `sourceId` into `targetId`, keeping target PII fields. */
export const mergeAttendeesKeepingTarget = async (input: {
  readonly privateKey: CryptoKey;
  readonly sourceId: number;
  readonly sourcePii: ReturnType<typeof blankAttendeePii>;
  readonly targetId: number;
  readonly targetPii: ReturnType<typeof blankAttendeePii>;
}): Promise<void> => {
  const [sourceBookings, targetBookings] = await Promise.all([
    liveBookingRows(input.sourceId),
    liveBookingRows(input.targetId),
  ]);
  const diff = await buildAttendeeMergeDiff(
    { ...input, sourceBookings, targetBookings },
    [],
  );
  await applyAttendeeMerge({
    decision: {
      answers: {},
      bookings: {},
      money: {},
      pii: {
        address: "target",
        email: "target",
        name: "target",
        phone: "target",
        special_instructions: "target",
      },
      version: diff.version,
    },
    diff,
    privateKey: input.privateKey,
    sourceId: input.sourceId,
    targetId: input.targetId,
    updateTargetPii: () => Promise.resolve(),
  });
};
