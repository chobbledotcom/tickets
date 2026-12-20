import { uniqueListingIds } from "#booking/listing-ids.ts";
import type { TxScope } from "#db/client.ts";
import { queryAllOn } from "#db/on-tx.ts";
import { readBatchOn } from "#db/read.ts";
import { existsOn } from "#db/record-table.ts";
import { equal, inQuery, inStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { bookingItemReads, kitIds } from "#db/stock/kit-reads.ts";
import { activeStockOrders, itemReservations } from "#db/stock/reservations.ts";
import {
  affectedBookings,
  type CatalogueEdit,
  type ImpactBlock,
  type ImpactRefusal,
  itemChangesFor,
  reviewImpact,
} from "#shared/stock/catalogue-impact.ts";

const listingsThatUse = (parentId: number) =>
  from(tables.stock_item_listings)
    .where((link) => inStatement(link.stockItemId, kitIds(parentId, "parents")))
    .values((link) => link.listingId);

const ordersFor = (edit: CatalogueEdit) =>
  activeStockOrders()
    .where((line) =>
      edit.table === "stock_item_accessories"
        ? inQuery(line.listingId, listingsThatUse(edit.parentId))
        : equal(line.listingId, edit.childId),
    )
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

/** A reserved unit needs its direct link and cannot require a kit. */
const blocksReservation = (tx: TxScope, edit: CatalogueEdit) => {
  const { table, parentId, childId, quantityRequired } = edit;
  if (table === "stock_item_accessories" && quantityRequired > 0)
    return existsOn(tx, itemReservations(parentId));
  if (table !== "stock_item_listings" || quantityRequired !== 0) return false;
  const claims = itemReservations(parentId).join(
    "line",
    tables.listing_attendees,
    (row) => equal(row.line.id, row.listingAttendeeId),
  );
  return existsOn(
    tx,
    claims.where((row) => equal(row.line.listingId, childId)),
  );
};

/** The write lock keeps the preview current until the transaction ends. */
export const checkImpactOn = async (
  tx: TxScope,
  edit: CatalogueEdit,
  previous: number,
  itemName: string,
  confirmation?: string,
): Promise<ImpactRefusal | ImpactBlock | null> => {
  if (previous === edit.quantityRequired) return null;
  if (await blocksReservation(tx, edit)) return "has_reservation";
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
