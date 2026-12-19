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
  getOverlappingBookings,
  type OverlappingBooking,
} from "#db/attendees/overlap.ts";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import type { DayRange } from "#db/capacity.ts";
import { listingNamesByIds } from "#db/listings/records.ts";
import { readAttendeeActiveAllocations } from "#db/stock/allocations/reads.ts";
import { requiredMapValue, unique } from "#fp";
import {
  type AttendeeLogisticsTabData,
  buildAttendeeLogisticsData,
  type LogisticsFormErrors,
  type LogisticsFormValues,
  parseLogisticsPlan,
  withSubmittedPlan,
} from "#routes/admin/attendee-logistics.ts";
import {
  type LoadedAttendee,
  storedFormLines,
} from "#routes/admin/attendee-page-data.ts";
import type { FormParams } from "#shared/form-data.ts";
import { idSet } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { AttendeeLogisticsPanel } from "#templates/admin/attendee-logistics-tab.tsx";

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
const loadOtherAttendees = async (
  entity: LoadedAttendee,
): Promise<AttendeeLogisticsTabData["others"]> => {
  const intervals = bookedIntervals(entity);
  if (intervals.length === 0) return [];
  const { start, end } = intervalBounds(intervals);
  const rows = (
    await getOverlappingBookings(entity.attendee.id, start, end)
  ).filter((row) => overlapsAnyInterval(intervals, row));
  if (rows.length === 0) return [];
  const missing = unique(rows.map((row) => row.listing_id)).filter(
    (id) => !entity.bookedListings.has(id),
  );
  const [names, extraListings] = await Promise.all([
    getAttendeeNamesByIds(
      unique(rows.map((row) => row.attendee_id)),
      await requireRequestPrivateKey(),
    ),
    missing.length > 0 ? listingNamesByIds(missing) : new Map<number, string>(),
  ]);
  return rows.map((row: OverlappingBooking) => ({
    attendeeId: row.attendee_id,
    endAt: row.end_at,
    endTime: row.end_time,
    listingName:
      entity.bookedListings.get(row.listing_id)?.name ??
      requiredMapValue(extraListings, row.listing_id),
    name: requiredMapValue(names, row.attendee_id),
    quantity: row.quantity,
    startAt: row.start_at,
    startTime: row.start_time,
  }));
};

const loadSelectors = async (entity: LoadedAttendee, form?: FormParams) => {
  const lines = await storedFormLines(entity);
  const data = await buildAttendeeLogisticsData(lines, entity.attendee);
  if (!form || !data) return data;
  return withSubmittedPlan(
    data,
    parseLogisticsPlan(form, lines, idSet(data.agents)),
  );
};

/** Build the panel data from stored (GET) or submitted (failed POST) values. */
export const buildLogisticsTabData = async (
  entity: LoadedAttendee,
  values: LogisticsFormValues,
  errors: LogisticsFormErrors,
  form?: FormParams,
): Promise<AttendeeLogisticsTabData> => {
  const [logistics, others, stockAllocations] = await Promise.all([
    loadSelectors(entity, form),
    loadOtherAttendees(entity),
    readAttendeeActiveAllocations(entity.attendee.id),
  ]);
  return {
    attendee: entity.attendee,
    logistics,
    others,
    stockAllocations,
    values,
    ...errors,
  };
};

/** Build the Logistics tab's panel for the entity page (GET path). */
export const loadLogisticsPanel = async (
  entity: LoadedAttendee,
): Promise<JSX.Element> =>
  AttendeeLogisticsPanel({
    data: await buildLogisticsTabData(
      entity,
      {
        address: entity.attendee.address,
        lat: entity.attendee.lat,
        lng: entity.attendee.lng,
      },
      { addressError: null, locationError: null },
    ),
  });
