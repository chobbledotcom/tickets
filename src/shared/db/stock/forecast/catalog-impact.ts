/** Transactional impact check for pool, kit, and listing-link edits against
 *  active customer bookings. */

import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import type { TxScope } from "#db/client.ts";
import { readBatchOn, readRowsPrimary } from "#db/read.ts";
import { among, equal, or } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { activeAllocationRowsQuery } from "#db/stock/allocations/guards.ts";
import {
  customerStockLinesQuery,
  customerStockLineWithDateSelect,
  STOCK_SUPPLY_COLUMNS,
  sortedStockSupplyItemsQuery,
  stockCatalogLinkReads,
  toStockBooking,
} from "#db/stock/forecast/catalog-reads.ts";
import { fieldById, requiredMapValue, unique } from "#fp";
import {
  applyCatalogChange,
  type CatalogEditChange,
  type CatalogEditImpact,
  type CatalogImpactRefusal,
  computeCatalogEditImpact,
} from "#shared/stock/forecast/catalog-impact.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";

/** Check live catalog and bookings inside `tx`. Refuse when `change` alters
 *  active orders and `confirmImpact` does not match. */
export const checkCatalogImpactOn = async (
  tx: TxScope,
  change: CatalogEditChange,
  confirmImpact?: string | undefined,
): Promise<CatalogImpactRefusal | null> => {
  const [items, poolLinks, itemLinks, kitLinks, pools, allocations] =
    await readBatchOn(tx, [
      sortedStockSupplyItemsQuery().pick(...STOCK_SUPPLY_COLUMNS),
      ...stockCatalogLinkReads(),
      activeAllocationRowsQuery().pick(
        "listingAttendeeId",
        "quantity",
        "status",
        "stockItemId",
      ),
    ]);
  const linkedListingIds = unique([
    ...poolLinks.map((l) => l.listingId),
    ...itemLinks.map((l) => l.listingId),
    ...(change.kind === "pool_listing_save" ||
    change.kind === "pool_listing_detach" ||
    change.kind === "item_listing_save" ||
    change.kind === "item_listing_detach"
      ? [change.listingId]
      : []),
  ]);
  const allocatedBookingIds = unique(
    allocations.map((a) => a.listingAttendeeId),
  );
  if (linkedListingIds.length === 0 && allocatedBookingIds.length === 0) {
    return null;
  }
  const [bookingRows] = await readBatchOn(tx, [
    customerStockLinesQuery()
      .join("listing", tables.listings, (line) =>
        equal(line.listingId, line.listing.id),
      )
      .where((line) =>
        or(
          among(line.listingId, linkedListingIds),
          among(line.id, allocatedBookingIds),
        ),
      )
      .select((line) => ({
        ...customerStockLineWithDateSelect(line),
        listingName: line.listing.name,
      })),
  ]);
  const timezone = settingsRead.timezone;
  const bookings = bookingRows.map((row) => toStockBooking(row, timezone));
  const beforeCatalog = { itemLinks, items, kitLinks, poolLinks };
  const afterCatalog = applyCatalogChange(beforeCatalog, change);
  const impact = readKitQuantity(() =>
    computeCatalogEditImpact({
      afterCatalog,
      allocations,
      beforeCatalog,
      bookings,
      poolNames: fieldById("name")(pools),
    }),
  );
  if (impact instanceof KitQuantityOverflow || impact.affected.length === 0) {
    return null;
  }
  if (confirmImpact !== undefined && confirmImpact === impact.fingerprint) {
    return null;
  }
  return { impact };
};

/** Decrypt customer names on affected orders for the HTML confirmation page. */
export const hydrateImpactAttendeeNames = async (
  impact: CatalogEditImpact,
  privateKey: () => Promise<CryptoKey>,
): Promise<CatalogEditImpact> => {
  const ids = unique(impact.affected.map((entry) => entry.attendeeId));
  const contacts = await readRowsPrimary(sealedContactsOf(ids));
  const names = await decryptAttendeeNames(contacts, await privateKey());
  return {
    ...impact,
    affected: impact.affected.map((entry) => ({
      ...entry,
      attendeeName: requiredMapValue(names, entry.attendeeId),
    })),
  };
};
