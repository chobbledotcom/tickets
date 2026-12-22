import { uniqueListingIds } from "#booking/listing-ids.ts";
import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import { primaryBatchPart, readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { availabilityReads } from "#db/stock/booking-availability.ts";
import { bookingCoverageReads } from "#db/stock/kit-reads.ts";
import type { LocationPathRow } from "#db/stock/link-writes.ts";
import { reviewedChoices } from "#db/stock/reservation-command.ts";
import { bookingReservations } from "#db/stock/reservations.ts";
import { mapNotNullish, requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  availabilityPage,
  type BookingAvailability,
  type StockCheck,
  type StockGaps,
  stockCheck,
  stockGaps,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import {
  type BookingNeeds,
  bookingCoverageFor,
} from "#shared/stock/kit-counts.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Order = Pick<
  AttendeeCoreBundle,
  "attendee" | "existing" | "bookedListings"
>;

/** The attendee page already has the booking dates and the refund decision. */
const stockLines = ({ attendee, existing, bookedListings }: Order) => {
  const timezone = settingsRead.timezone;
  const windowFor = stockWindowOrNull(todayDateInTz(timezone), timezone);
  return mapNotNullish(({ booking }: Order["existing"][number]) => {
    if (booking.quantity <= 0 || booking.refunded) return null;
    const listingId = booking.listing_id;
    const { date, name } = requiredMapValue(bookedListings, listingId);
    const period = { date, endAt: booking.end_at, startAt: booking.start_at };
    return {
      ...period,
      attendeeId: attendee.id,
      bookingId: booking.id,
      listingId,
      listingName: name,
      quantity: booking.quantity,
      window: windowFor(period),
    };
  })(existing);
};

export type BookingStock = BookingPeriod & {
  readonly bookingId: number;
  readonly checkDay: DateString | null;
  readonly listingName: string;
  readonly quantity: number;
  readonly needs: BookingNeeds;
  readonly returnBins: readonly LocationPathRow[];
  readonly reservations: readonly {
    id: number;
    stockItemId: number;
    revision: number;
    itemRevision: number;
    locationId: number;
    poolId: number | null;
    locationPath: string;
    trackingMode: DecodedRowOf<"stock_items">["trackingMode"];
    status: DecodedRowOf<"stock_allocations">["status"];
    canCheckOut: boolean;
    name: string;
    sku: string;
    quantity: number;
    extra: number;
  }[];
};

const neededRows = async (check: StockCheck, gaps: StockGaps) => {
  if (!gaps.items.size && !gaps.pools.size) return [[], []] as const;
  return readBatchPrimary(await availabilityReads(check, gaps));
};

/** Only the needed page has to wait for the counts from the first batch. */
export const bookingStockPart = async (
  order: Order,
  query: URLSearchParams,
): Promise<
  PagePart<{
    bookings: BookingStock[];
    availability: BookingAvailability;
  }>
> => {
  const lines = stockLines(order);
  const check = stockCheck(query, lines);
  if (check.kind !== "check" && !lines.length)
    return knownPart({ availability: check, bookings: [] });
  const listingIds = uniqueListingIds(lines);
  const bookingIds = lines.map((line) => line.bookingId);
  const out = from(tables.stock_allocations)
    .where({ listingAttendeeId: bookingIds, status: "checked_out" })
    .exists();
  const extra =
    check.kind === "check" && check.selection.mode !== "needed"
      ? await availabilityReads(check, null)
      : ([] as const);
  const stock = primaryBatchPart([
    ...bookingCoverageReads(listingIds, bookingIds),
    bookingReservations(bookingIds),
    from(tables.stock_locations)
      .where({ kind: "bin", status: "active" })
      .where(() => !isReadOnly() && out)
      .pick("id", "path"),
    ...extra,
  ]);
  return projectPart(
    stock,
    async ([items, direct, parts, pools, claims, bins, ...choices]) => {
      const returnBins = bins.length ? inTreeOrder(bins) : bins;
      const reservations = Map.groupBy(claims, (row) => row.bookingId);
      const coverageFor = bookingCoverageFor(items, direct, parts, pools);
      const bookings = lines.map(({ listingId, window, ...booking }) => {
        const rows = reservations.get(booking.bookingId) ?? [];
        const { needs, extras } = coverageFor(
          listingId,
          booking.quantity,
          rows,
        );
        return {
          ...booking,
          checkDay: window?.day ?? null,
          needs,
          reservations: rows.map((row) => ({
            ...row,
            extra: extras.get(row.id) ?? 0,
          })),
          returnBins,
        };
      });
      if (check.kind !== "check") return { availability: check, bookings };
      const selected = requireValue(
        bookings.find((booking) => booking.bookingId === check.bookingId),
        "Missing stock booking",
      );
      const gaps = stockGaps(selected.needs);
      const [page, links, holds] =
        choices.length === 0 ? await neededRows(check, gaps) : choices;
      return {
        availability: availabilityPage(
          check.selection,
          reviewedChoices(check, page, links),
          holds ?? [],
          gaps,
        ),
        bookings,
      };
    },
  );
};
