import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { readBatch } from "#db/read.ts";
import { inStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { kitIds } from "#db/stock/accessories.ts";
import { poolsForListings } from "#db/stock/pool-listings.ts";
import { requiredMapValue, unique } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import {
  type BookingNeeds,
  bookingNeedsFor,
} from "#shared/stock/kit-counts.ts";

export type BookingStock = BookingPeriod & {
  readonly bookingId: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly needs: BookingNeeds;
};

const readBookingKits = async (listingId: number[]) => {
  const links = from(tables.stock_item_listings).where({ listingId });
  const ids = kitIds(
    links.values((link) => link.stockItemId),
    "required",
  );
  const [items, direct, parts, pools] = await readBatch([
    from(tables.stock_items)
      .where((item) => inStatement(item.id, ids))
      .pick("id", "name", "sku"),
    links.pick("listingId", "stockItemId", "quantityRequired"),
    from(tables.stock_item_accessories)
      .where((part) => inStatement(part.parentItemId, ids))
      .pick(
        "parentItemId",
        "accessoryItemId",
        "quantityRequired",
        "requiredInKit",
      ),
    poolsForListings(listingId),
  ]);
  return bookingNeedsFor(items, direct, parts, pools);
};

/** The attendee page already has the booking dates and the refund decision. */
export const loadBookingStock = async ({
  existing,
  bookedListings,
}: Pick<AttendeeCoreBundle, "existing" | "bookedListings">): Promise<
  BookingStock[]
> => {
  const lines = existing.filter(
    ({ booking }) => booking.quantity > 0 && !booking.refunded,
  );
  if (!lines.length) return [];
  const listingIds = unique(lines.map(({ booking }) => booking.listing_id));
  const needsFor = await readBookingKits(listingIds);
  return lines.map(({ booking }) => {
    const { date, name } = requiredMapValue(bookedListings, booking.listing_id);
    return {
      bookingId: booking.id,
      date,
      endAt: booking.end_at,
      listingName: name,
      needs: needsFor(booking.listing_id, booking.quantity),
      quantity: booking.quantity,
      startAt: booking.start_at,
    };
  });
};
