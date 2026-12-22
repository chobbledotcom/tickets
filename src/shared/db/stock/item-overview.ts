/** The stock item Overview reads its kit, current claims and history together. */
import {
  combinePageParts,
  knownPart,
  type PagePart,
  primaryPageRows,
} from "#db/fill-together.ts";
import { recordsOf } from "#db/record-table.ts";
import { inQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  itemKitReads,
  kitMembersOf,
  type StockItemKitMember,
} from "#db/stock/accessories.ts";
import { liveHoldsQuery } from "#db/stock/hold-reads.ts";
import { listingChoices, listingChoicesQuery } from "#db/stock/item-choices.ts";
import {
  itemListingsQuery,
  type StockItemListingMember,
} from "#db/stock/item-listings.ts";
import {
  itemMovementsQuery,
  type StockItem,
  type StockMovement,
  shownMovement,
  stockItemLinkRows,
} from "#db/stock/items.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import {
  type ItemReservation,
  itemReservationPart,
} from "#db/stock/reservation-orders.ts";
import { readPeak, stockPeak } from "#db/stock/reservations.ts";
import { byId, requiredMapValue } from "#fp";
import { attachableAccessoryChoices } from "#shared/stock/accessories.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import {
  type KitRollup,
  kitAvailability,
  kitRollupFor,
} from "#shared/stock/kit-rollup.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type StockItemOverview = {
  readonly accessories: readonly StockItemKitMember[];
  readonly attachableChoices: readonly Pick<StockItem, "id" | "name" | "sku">[];
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly holds: readonly StockHold[];
  readonly kitRollup: KitRollup;
  readonly linkedListings: readonly StockItemListingMember[];
  readonly location: LocationPathRow;
  readonly movements: readonly StockMovement[];
  readonly onHand: number;
  readonly parents: readonly StockItemKitMember[];
  readonly pool: LinkOptionChoice | null;
  readonly occupiedToday: number;
  readonly reservations: readonly ItemReservation[];
  readonly today: DateString;
};

/** Only a writable, non-retired item offers new kit and listing links. */
export const stockItemOverviewPart = (
  item: StockItem,
  writable: boolean,
): PagePart<StockItemOverview> => {
  const canAttach = writable && !STOCK_ITEM_MACHINE.deletable(item);
  const today = todayDateInTz(settingsRead.timezone);
  const warehouse = settingsRead.features.warehouse;
  const { id } = item;
  const poolIds = recordsOf(tables.stock_items)
    .byId(id)
    .values((row) => row.poolId);
  const pool = from(tables.stock_pools)
    .where((row) => inQuery<number | null>(row.id, poolIds))
    .pick("id", "name");
  return combinePageParts(
    {
      ...itemKitReads(id, canAttach, today),
      choices: primaryPageRows(canAttach ? stockItemLinkRows : null),
      holds: primaryPageRows(liveHoldsQuery(today, warehouse ? [id] : [])),
      linkedListings: primaryPageRows(itemListingsQuery(id)),
      listings: primaryPageRows(canAttach ? listingChoicesQuery() : null),
      movements: primaryPageRows(itemMovementsQuery(id)),
      peaks: primaryPageRows(stockPeak(id, today, today)),
      pools: primaryPageRows(pool),
      reservations: warehouse ? itemReservationPart(id) : knownPart([]),
    },
    ({
      choices,
      holds,
      kitHolds,
      linkedListings,
      links,
      listings,
      locations,
      movements,
      peaks,
      physicalItems,
      pools,
      reservations,
    }) => {
      const items = kitAvailability(physicalItems, kitHolds);
      const itemById = byId(items);
      const { locationId, quantity } = requiredMapValue(itemById, id);
      return {
        ...kitMembersOf(links, items, locations, id),
        attachableChoices: canAttach
          ? attachableAccessoryChoices(id, choices, links)
          : [],
        attachableListings: listingChoices(
          canAttach ? listings : undefined,
          linkedListings,
        ),
        holds,
        kitRollup: kitRollupFor(
          id,
          itemById,
          links,
          settingsRead.warehouseReservedReady,
        ),
        linkedListings,
        location: requiredMapValue(byId(locations), locationId),
        movements: movements.map(shownMovement),
        occupiedToday: Number(readPeak(peaks).quantity),
        onHand: quantity,
        pool: pools[0] ?? null,
        reservations,
        today,
      };
    },
  );
};
