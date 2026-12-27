/**
 * Data loaders for the attendee Logistics tab. They load the address and
 * pinned-location form values, the logistics start/end selectors, and the
 * "Other Attendees" list of bookings on the same dates.
 *
 * GET renders through the attendee entity page (attendee-page.ts). The POST
 * lives in attendee-logistics-routes.ts. This module is the seam between
 * them, so neither imports the other — the same split the Edit tab uses
 * (attendee-page-data.ts / attendee-form-routes.ts).
 */

import { maxBy } from "@std/collections/max-by";
import { minBy } from "@std/collections/min-by";
import {
  type OverlappingBooking,
  overlappingBookingsPart,
  overlappingIdQueries,
} from "#db/attendees/overlap.ts";
import { attendeeNamesPart } from "#db/attendees/queries.ts";
import type { DayRange } from "#db/capacity.ts";
import { combinePageParts, knownPart } from "#db/fill-together.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import {
  type CustomerRecord,
  readWithBanner,
} from "#features/admin/attendee-overview-data.ts";
import {
  type LoadedAttendee,
  storedFormLines,
} from "#features/admin/attendee-page-data.ts";
import { customerReservationsPart } from "#features/admin/attendee-reservation-data.ts";
import { requiredMapValue } from "#fp";
import type { FormParams } from "#shared/form-data.ts";
import { idSet } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type AttendeeLogisticsTabData,
  attendeeLogisticsPart,
  type LogisticsFormErrors,
  type LogisticsFormValues,
  parseLogisticsPlan,
  withSubmittedPlan,
} from "./attendee-logistics.ts";

/** The attendee's real dated booking windows (quantity > 0 only). */
export const bookedIntervals = (entity: {
  existing: readonly {
    booking: {
      end_at: string | null;
      quantity: number;
      start_at: string | null;
    };
  }[];
}): DayRange[] =>
  entity.existing.flatMap(({ booking }) =>
    booking.quantity > 0 && booking.start_at !== null
      ? [
          {
            endAt: requireValue(
              booking.end_at,
              "Dated booking has no end date",
            ),
            startAt: booking.start_at,
          },
        ]
      : [],
  );

/** Whether a booking's [start_at, end_at) range overlaps any of the windows.
 * It is the same predicate the SQL uses, re-applied per window so a gap
 * between two bookings never counts as booked. */
export const overlapsAnyInterval = (
  intervals: DayRange[],
  row: { start_at: string; end_at: string },
): boolean =>
  intervals.some(
    (interval) =>
      row.start_at < interval.endAt && row.end_at > interval.startAt,
  );

/** Bound the SQL read without a sort or a copy of the dates. */
const intervalBounds = (intervals: DayRange[]) => {
  const first = minBy(intervals, (interval) => interval.startAt);
  const last = maxBy(intervals, (interval) => interval.endAt);
  return {
    end: requireValue(last, "Booked intervals are non-empty").endAt,
    start: requireValue(first, "Booked intervals are non-empty").startAt,
  };
};

/** Load and label the other attendees booked on overlapping dates. One query
 * bounded to the whole booked span, then filtered to the actual windows. An
 * attendee booked only in a gap between this attendee's bookings never
 * appears. */
const otherAttendeesPart = (entity: LoadedAttendee, privateKey: CryptoKey) => {
  const intervals = bookedIntervals(entity);
  if (!intervals.length)
    return knownPart<AttendeeLogisticsTabData["others"]>([]);
  const { start, end } = intervalBounds(intervals);
  const id = entity.attendee.id;
  const ids = overlappingIdQueries(id, start, end);
  return combinePageParts(
    {
      attendeeNames: attendeeNamesPart(ids.attendees, () =>
        Promise.resolve(privateKey),
      ),
      listingNames: namesByIdsPart(tables.listings, ids.listings),
      rows: overlappingBookingsPart(id, start, end),
    },
    ({ attendeeNames, listingNames, rows }) =>
      rows
        .filter((row: OverlappingBooking) =>
          overlapsAnyInterval(intervals, row),
        )
        .map((row: OverlappingBooking) => ({
          attendeeId: row.attendee_id,
          endAt: row.end_at,
          endTime: row.end_time,
          listingName:
            entity.bookedListings.get(row.listing_id)?.name ??
            requiredMapValue(listingNames, row.listing_id),
          name: requiredMapValue(attendeeNames, row.attendee_id),
          quantity: row.quantity,
          startAt: row.start_at,
          startTime: row.start_time,
        })),
  );
};

const logisticsTabPart = async (
  entity: LoadedAttendee,
  values: LogisticsFormValues,
  errors: LogisticsFormErrors,
  form?: FormParams,
) => {
  const [lines, privateKey] = await Promise.all([
    storedFormLines(entity),
    requireRequestPrivateKey(),
  ]);
  return combinePageParts(
    {
      logistics: attendeeLogisticsPart(lines, entity.attendee),
      others: otherAttendeesPart(entity, privateKey),
      reservations: customerReservationsPart(entity),
    },
    ({ logistics, others, reservations }): AttendeeLogisticsTabData => ({
      attendee: entity.attendee,
      logistics:
        form && logistics
          ? withSubmittedPlan(
              logistics,
              parseLogisticsPlan(form, lines, idSet(logistics.agents)),
            )
          : logistics,
      others,
      reservations,
      values,
      ...errors,
    }),
  );
};

export type SubmittedLogistics = {
  errors: LogisticsFormErrors;
  form: FormParams;
  values: LogisticsFormValues;
};

export const loadAttendeeLogistics = async (
  entity: CustomerRecord,
  submitted?: SubmittedLogistics,
) => {
  const { address, lat, lng } = entity.attendee;
  const details = await logisticsTabPart(
    entity,
    submitted?.values ?? { address, lat, lng },
    submitted?.errors ?? { addressError: null, locationError: null },
    submitted?.form,
  );
  return readWithBanner(entity, details);
};
