// effects: pure
/**
 * The single definition of "which row" a listing line targets:
 * `(listing_id, date, parent_listing_id, package_group_id)`, which for one
 * attendee picks out exactly one row of the `listing_attendees` unique index.
 *
 * `parentListingId` keeps the same child chosen under two parents as two rows.
 * `packageGroupId` keeps the same listing booked through two overlapping
 * packages as one row per path. A 0 in either mirrors the DB default.
 *
 * Dependency-free, so form validation and the DB write layer can both dedupe on
 * it without dragging in the rest of the DB layer.
 */

import * as v from "valibot";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import { seenBefore } from "#shared/seen-before.ts";
import { isUtcInstantOfRealDay } from "#shared/validation/date-string.ts";
import {
  NonNegativeIntSchema,
  PositiveIntSchema,
} from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import { blankOr } from "#shared/validation/string.ts";

/** Nullable UTC instant used in booking slot keys and hidden review fields. */
export const NullableUtcInstantSchema: v.GenericSchema<string, string | null> =
  blankOr(v.pipe(v.string(), v.check(isUtcInstantOfRealDay)), null);

const BookingSlotSchema = v.object({
  listingId: PositiveIntSchema,
  packageGroupId: NonNegativeIntSchema,
  parentListingId: NonNegativeIntSchema,
  startAt: NullableUtcInstantSchema,
});

export type ParsedBookingSlot = Readonly<
  v.InferOutput<typeof BookingSlotSchema>
>;

/** The columns that name the booking slot of a row. */
export type BookingSlotColumns = Pick<
  ListingAttendeeRow,
  "listing_id" | "package_group_id" | "parent_listing_id" | "start_at"
>;

/** The values that name a booking slot, in the column order of the
 * `listing_attendees` unique index. */
export type BookingSlotValues = readonly [
  listingId: number,
  startAt: string | null,
  parentListingId: number,
  packageGroupId: number,
];

/** The slot values of a stored booking row. */
export const slotOfRow = (row: BookingSlotColumns): BookingSlotValues => [
  row.listing_id,
  row.start_at,
  row.parent_listing_id,
  row.package_group_id,
];

/** Identity of a booking slot:
 * `${listingId}|${date}|${parentListingId}|${packageGroupId}`. Two rows with
 * the same slot collide on the `listing_attendees` unique index. */
export type BookingSlotKey = `${number}|${string}|${number}|${number}`;

export const bookingSlotKey = (
  listingId: number,
  date: string | null | undefined,
  parentListingId = 0,
  packageGroupId = 0,
): BookingSlotKey =>
  `${listingId}|${date ?? ""}|${parentListingId}|${packageGroupId}`;

/** Parse a slot key produced by `bookingSlotKey` from a stored booking row. */
export const parseBookingSlotKey = (key: string): ParsedBookingSlot | null => {
  const parts = key.split("|");
  if (parts.length !== 4) return null;
  const [listingId, startAt, parentListingId, packageGroupId] = parts;
  return parseOrNull(BookingSlotSchema, {
    listingId,
    packageGroupId,
    parentListingId,
    startAt,
  });
};
/** True when any two of the given lines target the same booking slot — the
 * unique index rejects such a pair. Shared by the create and edit paths so
 * the slot identity is defined once. */
export const hasDuplicateBookingSlot = (
  lines: readonly {
    listingId: number;
    date?: string | null | undefined;
    parentListingId?: number | undefined;
    packageGroupId?: number | undefined;
  }[],
): boolean => {
  const alreadySeen = seenBefore();
  for (const line of lines) {
    const key = bookingSlotKey(
      line.listingId,
      line.date,
      line.parentListingId ?? 0,
      line.packageGroupId ?? 0,
    );
    if (alreadySeen(key)) return true;
  }
  return false;
};
