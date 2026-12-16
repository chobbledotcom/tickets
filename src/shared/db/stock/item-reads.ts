/**
 * Read projections for a single stock item's Overview page and movement history.
 */

import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { readBatchPrimary } from "#db/read.ts";
import { desc } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  assembleItemKit,
  itemKitReads,
  kitMembersOf,
  type StockItemKitMember,
} from "#db/stock/accessories.ts";
import { itemAllocationStatusesQuery } from "#db/stock/allocation-guards.ts";
import {
  type ItemAllocationView,
  itemAllocationsQuery,
  withAttendeeName,
} from "#db/stock/allocation-reads.ts";
import {
  itemListingLinks,
  type StockItemListingMember,
} from "#db/stock/item-listings.ts";
import { itemLinkOptionsQuery, type StockItem } from "#db/stock/items.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import { listingChoicesQuery } from "#db/stock/listing-links.ts";
import { byId, requiredMapValue, uniqueBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { attachableAccessoryChoices } from "#shared/stock/accessories.ts";
import { attachableListingChoicesFor } from "#shared/stock/item-listings.ts";
import {
  allowedItemEventsWithAllocations,
  itemAllocationHold,
  type MovementPlace,
  movementPlace,
} from "#shared/stock/items.ts";
import type { KitRollup } from "#shared/stock/kit-rollup.ts";
import {
  STOCK_ITEM_MACHINE,
  type StockItemEvent,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import type { StockMovementKind } from "#shared/stock/primitives.ts";

type MovementRow = DecodedRowOf<"stock_movements">;

/** One row of the history of an item, as the page of the item shows it. A
 *  status change always holds the status before it. */
export type StockMovement = Pick<MovementRow, "created" | "id" | "toStatus"> & {
  readonly fromPlace: MovementPlace;
  readonly toPlace: MovementPlace;
} & (
    | {
        readonly fromStatus: StockItemStatus;
        readonly kind: "status_change";
      }
    | {
        readonly fromStatus: MovementRow["fromStatus"];
        readonly kind: Exclude<StockMovementKind, "status_change">;
      }
  );

const movementColumns = columnsNamed([
  "created",
  "fromLocationId",
  "fromStatus",
  "id",
  "kind",
  "toLocationId",
  "toStatus",
]);

/** The history of one item, newest first. Each row reads the path of each
 *  location that it names in the same statement. */
export const itemMovementsQuery = (id: number) =>
  from(tables.stock_movements, { fromLocation: {}, toLocation: {} })
    .where({ stockItemId: id })
    .orderBy((movement) => [desc(movement.id)])
    .select((movement) => ({
      ...movementColumns(movement),
      fromPath: movement.fromLocation.path,
      toPath: movement.toLocation.path,
    }));

/** One stored row of history as the page shows it. */
export const shownMovement = ({
  fromLocationId,
  fromPath,
  fromStatus,
  kind,
  toLocationId,
  toPath,
  ...movement
}: Pick<MovementRow, "created" | "fromStatus" | "id" | "kind" | "toStatus"> &
  Pick<MovementRow, "fromLocationId" | "toLocationId"> & {
    readonly fromPath: string | null;
    readonly toPath: string | null;
  }): StockMovement => {
  const shown = {
    ...movement,
    fromPlace: movementPlace(fromLocationId, fromPath),
    toPlace: movementPlace(toLocationId, toPath),
  };
  return kind === "status_change"
    ? {
        ...shown,
        fromStatus: requireValue(
          fromStatus,
          `The status change ${movement.id} holds no status before it`,
        ),
        kind,
      }
    : { ...shown, fromStatus, kind };
};

/** The identity and task data shown beside an item. */
export type StockItemOverview = {
  readonly accessories: readonly StockItemKitMember[];
  readonly checkedOutQuantity: number;
  readonly allocations: readonly ItemAllocationView[];
  readonly allowedEvents: readonly StockItemEvent[];
  readonly attachableChoices: readonly Pick<StockItem, "id" | "name" | "sku">[];
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly kitRollup: KitRollup;
  readonly linkedListings: readonly StockItemListingMember[];
  readonly location: LocationPathRow;
  readonly movements: readonly StockMovement[];
  readonly parents: readonly StockItemKitMember[];
  readonly pool: LinkOptionChoice | null;
};

const decryptRecentAllocations = async (
  recentAllocs: readonly (Omit<ItemAllocationView, "attendeeName"> & {
    readonly piiBlob: string;
  })[],
  getPrivateKey: () => Promise<CryptoKey>,
): Promise<ItemAllocationView[]> => {
  if (recentAllocs.length === 0) return [];
  const contacts = uniqueBy(
    (row: (typeof recentAllocs)[number]) => row.attendeeId,
  )(recentAllocs).map(({ attendeeId, piiBlob }) => ({
    id: attendeeId,
    piiBlob,
  }));
  const names = await decryptAttendeeNames(contacts, await getPrivateKey());
  return recentAllocs.map(({ piiBlob: _piiBlob, ...row }) =>
    withAttendeeName(names)(row),
  );
};

/** Load one stock item's Overview data in one primary batch. */
export const stockItemOverviewData = async (
  item: StockItem,
  writable: boolean,
  getPrivateKey: () => Promise<CryptoKey>,
): Promise<StockItemOverview> => {
  const canAttach = writable && !STOCK_ITEM_MACHINE.deletable(item);
  const baseReads = [
    ...itemKitReads(item.id, canAttach),
    itemListingLinks.withNames(item.id),
    itemMovementsQuery(item.id),
    itemAllocationStatusesQuery(item.id),
    itemAllocationsQuery(item.id),
    ...(canAttach
      ? ([listingChoicesQuery(), itemLinkOptionsQuery()] as const)
      : ([] as const)),
  ] as const;
  const [
    poolRows,
    items,
    links,
    locations,
    checkedOut,
    linkedListings,
    movements,
    activeAllocRows,
    recentAllocs,
    listings,
    choices,
  ] =
    item.poolId === null
      ? ([
          [] as readonly LinkOptionChoice[],
          ...(await readBatchPrimary(baseReads)),
        ] as const)
      : await readBatchPrimary([
          from(tables.stock_pools)
            .where({ id: item.poolId })
            .pick("id", "name"),
          ...baseReads,
        ]);
  const { itemById, kitRollup, outByItem } = assembleItemKit(
    item.id,
    items,
    links,
    checkedOut,
  );
  const locationId = requiredMapValue(itemById, item.id).locationId;
  const allocations = await decryptRecentAllocations(
    recentAllocs,
    getPrivateKey,
  );
  return {
    ...kitMembersOf(links, items, locations, item.id),
    allocations,
    allowedEvents: allowedItemEventsWithAllocations(
      item.status,
      itemAllocationHold(activeAllocRows),
    ),
    attachableChoices: choices
      ? attachableAccessoryChoices(item.id, choices, links)
      : [],
    attachableListings: attachableListingChoicesFor(listings, linkedListings),
    checkedOutQuantity: outByItem.get(item.id) ?? 0,
    kitRollup,
    linkedListings,
    location: requiredMapValue(byId(locations), locationId),
    movements: movements.map(shownMovement),
    pool: poolRows[0] ?? null,
  };
};
