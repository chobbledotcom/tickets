/**
 * Stock items table operations.
 *
 * An item keeps its SKU as sealed text and as a blind index, so no two items
 * share a SKU. A save reads the location that it names inside its
 * transaction. A parallel write cannot remove it between the check and the
 * write.
 */

import { queryAllPrimary, type TxScope } from "#db/client.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { readBatchPrimary, readRows } from "#db/read.ts";
import { recordsOf } from "#db/record-table.ts";
import { desc } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  hasKitLinks,
  hasMultiUnitAccessoryLink,
  itemKitReads,
  kitMembersOf,
  type StockItemKitMember,
} from "#db/stock/accessories.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import { activeHoldsQuery, liveHoldsQuery } from "#db/stock/hold-reads.ts";
import { hasLiveHold } from "#db/stock/holds.ts";
import {
  hasListingLinks,
  hasMultiUnitListingLink,
  itemListingsQuery,
  type StockItemListingMember,
} from "#db/stock/item-listings.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import {
  findMovementByIdempotencyKey,
  recordMovement,
} from "#db/stock/movement-writes.ts";
import {
  clearStockRecordLinks,
  deleteStoredRow,
  firstRowOn,
  type KeyedWrite,
  keyedSave,
  newScanTokenColumns,
  type RevisionChecked,
  readCheckedRowOn,
  revisionWrites,
  saveStockAttributesOn,
  statusCommand,
} from "#db/stock/revision-writes.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { byId, requiredMapValue } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { attachableAccessoryChoices } from "#shared/stock/accessories.ts";
import type { StockItemFieldsInput } from "#shared/stock/fields.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import { attachableListingChoices } from "#shared/stock/item-listings.ts";
import {
  type MovementPlace,
  movementPlace,
  type StockItemFacts,
  type StockItemSaveFailure,
  type StockItemTransition,
  type StockItemTransitionFailure,
  savedMovementOrNull,
  statusChangeOf,
  stockItemRefusalOrNull,
  stockItemValues,
} from "#shared/stock/items.ts";
import {
  type KitRollup,
  kitAvailability,
  kitRollupFor,
} from "#shared/stock/kit-rollup.ts";
import {
  itemEventBlockedByHold,
  STOCK_ITEM_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  type StockMovementKind,
  stockKeyText,
} from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const table = tables.stock_items;

export type StockItem = DecodedRowOf<"stock_items">;

/** An item to write. An update names the revision that its page read. A
 *  create names none. */
export type StockItemInput = StockItemFieldsInput & RevisionChecked;

const allRows = requestCachedTable(table, "id");

/** Every stock item row. */
export const getAllStockItems = (): Promise<StockItem[]> => allRows.getAll();

const itemLinkOptionsQuery = () =>
  from(table).sortedBy("id").pick("id", "name", "sku", "status");

/** Narrow item fields for image link pickers. */
export const getStockItemLinkOptions = (): Promise<
  Pick<StockItem, "id" | "name" | "sku" | "status">[]
> => readRows(itemLinkOptionsQuery());

/** The id and the name of each listing, for a list of choices. */
export const listingChoicesQuery = () =>
  from(tables.listings).sortedBy("id").pick("id", "name");

const locationChoicesQuery = () =>
  from(tables.stock_locations).pick("id", "path");

export type StockItemChoices = {
  readonly locations: readonly LocationPathRow[];
};

/** Read just the location paths on the primary, not a cache of the catalogue. */
export const stockItemChoices = async (): Promise<StockItemChoices> => ({
  locations: inTreeOrder(await queryAllPrimary(locationChoicesQuery())),
});

/** One item by id, or null when it is gone. */
export const getStockItem = (id: number): Promise<StockItem | null> =>
  recordsOf(table).find(id);

export const readStockItemOn = readCheckedRowOn(table);

type SkuWrite = KeyedWrite<"stock_items", "skuIndex">;

const saveBySku = keyedSave(
  table,
  "skuIndex",
  "sku_taken",
  newScanTokenColumns,
);

const savedColumns = [
  "locationId",
  "revision",
  "status",
  "quantity",
  "trackingMode",
] as const;
type StoredItem = Pick<StockItem, (typeof savedColumns)[number]>;

/** The values of a save with a default for each one that it left out. */
type SavedValues = ReturnType<typeof stockItemValues>;

/** The facts that the rules of a save read, from the write transaction. */
const savedFacts = async (
  tx: TxScope,
  id: number | null,
  locationId: number,
  values: SavedValues,
  stored: StoredItem | undefined,
): Promise<StockItemFacts> => {
  const location = await firstRowOn(
    tx,
    from(tables.stock_locations).where({ id: locationId }).pick("id", "status"),
  );
  return {
    hasMultiUnitAccessoryLink:
      id === null ? false : await hasMultiUnitAccessoryLink(tx, id),
    hasMultiUnitListingLink:
      id === null ? false : await hasMultiUnitListingLink(tx, id),
    location: location ?? null,
    quantity: values.quantity,
    status: stored?.status ?? STOCK_ITEM_MACHINE.start,
    storedLocationId: stored?.locationId ?? null,
    trackingMode: values.trackingMode,
  };
};

/** The columns of one save, and the SKU as the table keeps it. */
const skuWrite = (
  input: StockItemInput,
  values: SavedValues,
  revision: number,
): SkuWrite => {
  const sku = stockKeyText(input.sku);
  return {
    columns: {
      ...values,
      description: input.description,
      heightMm: input.heightMm,
      lengthMm: input.lengthMm,
      locationId: input.locationId,
      name: input.name,
      revision,
      sku,
      weightG: input.weightG,
      widthMm: input.widthMm,
    },
    key: sku,
  };
};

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

/** One stored row of history as the page shows it. Each location becomes
 *  the place that the page names. The table refuses a status change with no
 *  status before it, so such a row is a fault. */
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
  readonly attachableChoices: readonly Pick<StockItem, "id" | "name" | "sku">[];
  readonly attachableListings: readonly LinkOptionChoice[];
  readonly holds: readonly StockHold[];
  readonly kitRollup: KitRollup;
  readonly linkedListings: readonly StockItemListingMember[];
  readonly location: LocationPathRow;
  readonly movements: readonly StockMovement[];
  readonly parents: readonly StockItemKitMember[];
  readonly today: DateString;
};

/** Only a writable, non-retired item offers new kit and listing links. */
export const stockItemOverviewData = async (
  item: StockItem,
  writable: boolean,
): Promise<StockItemOverview> => {
  const canAttach = writable && !STOCK_ITEM_MACHINE.deletable(item);
  const today = todayDateInTz(settingsRead.timezone);
  const choiceReads = canAttach
    ? ([listingChoicesQuery(), itemLinkOptionsQuery()] as const)
    : ([] as const);
  const [
    physicalItems,
    links,
    locations,
    kitHolds,
    holds,
    linkedListings,
    movements,
    listings,
    choices,
  ] = await readBatchPrimary([
    ...itemKitReads(item.id, canAttach, today),
    liveHoldsQuery(today, settingsRead.features.warehouse ? [item.id] : []),
    itemListingsQuery(item.id),
    itemMovementsQuery(item.id),
    ...choiceReads,
  ]);
  const items = kitAvailability(physicalItems, kitHolds);
  const itemById = byId(items);
  const locationId = requiredMapValue(itemById, item.id).locationId;
  return {
    ...kitMembersOf(links, items, locations, item.id),
    attachableChoices: choices
      ? attachableAccessoryChoices(item.id, choices, links)
      : [],
    attachableListings: listings
      ? attachableListingChoices(
          listings.toReversed(),
          new Set(linkedListings.map((link) => link.listingId)),
        )
      : [],
    holds,
    kitRollup: kitRollupFor(
      item.id,
      itemById,
      links,
      settingsRead.warehouseReservedReady,
    ),
    linkedListings,
    location: requiredMapValue(byId(locations), locationId),
    movements: movements.map(shownMovement),
    today,
  };
};

const conflictsWithHolds = async (
  tx: TxScope,
  id: number,
  stored: StoredItem,
  values: SavedValues,
) => {
  const modeChanged = stored.trackingMode !== values.trackingMode;
  if (!modeChanged && values.quantity >= stored.quantity) return false;
  const day = todayDateInTz(settingsRead.timezone);
  const live = await firstRowOn(tx, activeHoldsQuery(day, [id]));
  return live !== undefined && (modeChanged || values.quantity < live.quantity);
};

/** The create and the update of an item. Each one checks the rules and then
 *  writes. A create starts the history of the item, and a move adds a row. */
export const stockItemWrites = revisionWrites({
  read: async (tx, id) => {
    const stored: StoredItem | undefined =
      id === null
        ? undefined
        : await firstRowOn(
            tx,
            from(table)
              .where({ id })
              .pick(...savedColumns),
          );
    return { stored };
  },
  save: async (
    tx,
    id,
    input: StockItemInput,
    { stored },
    revision,
  ): Promise<Result<StockItem, StockItemSaveFailure>> => {
    const values = stockItemValues(input);
    if (
      stored &&
      id !== null &&
      (await conflictsWithHolds(tx, id, stored, values))
    )
      return errorResult("has_hold");
    const refusal = stockItemRefusalOrNull(
      await savedFacts(tx, id, input.locationId, values, stored),
    );
    if (refusal !== null) return errorResult(refusal);
    const saved = await saveBySku(id, skuWrite(input, values, revision), tx);
    if (!saved.ok) return saved;
    await saveStockAttributesOn(
      tx,
      "stock_item",
      saved.value.id,
      input.attributeOptionIds,
      input.attributeRefusalMessage,
    );
    const movement = savedMovementOrNull(stored, saved.value);
    if (movement !== null) await recordMovement(tx, saved.value, movement);
    return okResult(await stockSnapshotOn(tx, "stock_item", saved.value));
  },
});

/** Check whether `idempotencyKey` already recorded a movement inside `tx`.
 *  Returns `null` when unseen, `errorResult("idempotency_conflict")` when
 *  reused for a different item/command, or the live item snapshot to replay. */
export const replayStockItemByKeyOn = async (
  tx: TxScope,
  id: number,
  idempotencyKey: string | undefined,
  matches: (
    prior: NonNullable<
      Awaited<ReturnType<typeof findMovementByIdempotencyKey>>
    >,
  ) => boolean,
): Promise<Result<
  StockItem & { attributeOptionIds: number[] },
  "idempotency_conflict"
> | null> => {
  if (idempotencyKey === undefined) return null;
  const prior = await findMovementByIdempotencyKey(tx, idempotencyKey);
  if (prior === undefined) return null;
  if (prior.stockItemId !== id || !matches(prior)) {
    return errorResult("idempotency_conflict");
  }
  const current = await readCheckedRowOn(table)(tx, id);
  return okResult(await stockSnapshotOn(tx, "stock_item", current));
};

const replayTransitionOn = (
  tx: TxScope,
  id: number,
  command: StockItemTransition,
) =>
  replayStockItemByKeyOn(tx, id, command.idempotencyKey, (prior) => {
    if (prior.kind !== "status_change") return false;
    const fromStatus = requireValue(
      prior.fromStatus,
      "status_change movement missing from_status",
    );
    // A manual reservation in the history was an available item.
    const source = fromStatus === "reserved" ? "available" : fromStatus;
    return (
      STOCK_ITEM_MACHINE.moveOrRefusal(source, command.event) === prior.toStatus
    );
  });

/** Move one item to another status. The change and its row of history
 *  commit together. Retiring an item that still holds kit or listing links
 *  is refused. A command that repeats a replay key answers the row and
 *  writes nothing. */
export const transitionStockItem: (
  id: number,
  command: StockItemTransition,
) => Promise<
  Result<
    StockItem & { attributeOptionIds: number[]; replayed: boolean },
    StockItemTransitionFailure
  >
> = statusCommand({
  activityName: STOCK_ITEM_ACTIVITY_NAME,
  check: async (tx, id, next, command) => {
    if (itemEventBlockedByHold(command.event) && (await hasLiveHold(tx, id)))
      return "has_hold";
    if (!STOCK_ITEM_MACHINE.deletable(next)) return null;
    if (await hasKitLinks(tx, id)) return "has_kit_links";
    return (await hasListingLinks(tx, id)) ? "has_listing_links" : null;
  },
  machine: STOCK_ITEM_MACHINE,
  replay: replayTransitionOn,
  rows: recordsOf(table),
  target: "stock_item",
  written: (tx, item, stored, command) =>
    recordMovement(tx, item, statusChangeOf(stored, command.idempotencyKey)),
});

/** Delete one item, its history, and its attributes, notes, and image uses. */
export const deleteStockItem = deleteStoredRow({
  before: (id) => [
    deleteFrom(tables.stock_movements).where({ stockItemId: id }),
    deleteFrom(tables.stock_holds).where({ stockItemId: id }),
    ...clearStockRecordLinks("stock_item", id),
  ],
  machine: STOCK_ITEM_MACHINE,
  remove: deleteFrom(table),
  rows: recordsOf(table),
});
