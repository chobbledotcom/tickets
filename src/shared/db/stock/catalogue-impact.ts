import { uniqueListingIds } from "#booking/listing-ids.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import type { TxScope } from "#db/client.ts";
import { queryAllOn } from "#db/on-tx.ts";
import { readBatchOn } from "#db/read.ts";
import {
  equal,
  greaterThan,
  inQuery,
  inStatement,
  literal,
  not,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { bookingItemReads, kitIds } from "#db/stock/kit-reads.ts";
import {
  affectedBookings,
  type CatalogueEdit,
  type ImpactRefusal,
  itemChangesFor,
  reviewImpact,
} from "#shared/stock/catalogue-impact.ts";

const listingsThatUse = (parentId: number) =>
  from(tables.stock_item_listings)
    .where((link) => inStatement(link.stockItemId, kitIds(parentId, "parents")))
    .values((link) => link.listingId);

const ordersFor = (edit: CatalogueEdit) =>
  from(tables.listing_attendees, { attendee: {}, listing: {} })
    .where((line) => [
      edit.table === "stock_item_accessories"
        ? inQuery(line.listingId, listingsThatUse(edit.parentId))
        : equal(line.listingId, edit.childId),
      equal(line.attendee.kind, literal(ATTENDEE_KIND)),
      greaterThan(line.quantity, 0),
      not(refundedForBooking(refundedRowOf(line))),
    ])
    .sortedBy("id")
    .select((line) => ({
      attendeeId: line.attendeeId,
      date: line.listing.date,
      endAt: line.endAt,
      listingAttendeeId: line.id,
      listingId: line.listingId,
      listingName: line.listing.name,
      quantity: line.quantity,
      startAt: line.startAt,
    }));

/** The write lock keeps the preview current until the transaction ends. */
export const checkImpactOn = async (
  tx: TxScope,
  edit: CatalogueEdit,
  previous: number,
  itemName: string,
  confirmation?: string,
): Promise<ImpactRefusal | "count_overflow" | null> => {
  if (previous === edit.quantityRequired) return null;
  const bookings = await queryAllOn(ordersFor(edit), tx);
  if (!bookings.length) return null;
  const listingIds = uniqueListingIds(bookings);
  const changes =
    edit.table === "stock_pool_listings"
      ? () => [
          {
            afterRequired: edit.quantityRequired,
            beforeRequired: previous,
            resourceId: edit.parentId,
            resourceKind: "pool" as const,
            resourceName: itemName,
          },
        ]
      : itemChangesFor(
          edit,
          await readBatchOn(
            tx,
            bookingItemReads(
              listingIds,
              edit.table === "stock_item_listings"
                ? edit.parentId
                : edit.childId,
            ),
          ),
        );
  const orders = affectedBookings(bookings, listingIds, changes);
  return orders === "count_overflow"
    ? orders
    : reviewImpact(edit, orders, confirmation);
};
