/**
 * Stock items table operations.
 *
 * An item keeps its SKU as sealed text and as a blind index, so no two items
 * share a SKU. A save reads the location that it names inside its
 * transaction. A parallel write cannot remove it between the check and the
 * write.
 */

import type { TxScope } from "#db/client.ts";
import { readBatchOn, readBatchPrimary, readRows } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  directKitLinks,
  multiUnitAccessoryLinkQuery,
} from "#db/stock/accessories.ts";
import {
  activeAllocationsWithWindowsQuery,
  itemActiveAllocationRowsQuery,
  itemAllocationFactsFromRows,
  itemAllocationStatusesQuery,
} from "#db/stock/allocation-guards.ts";
import { stockSnapshotOn } from "#db/stock/attribute-snapshot.ts";
import {
  itemListingLinksQuery,
  multiUnitListingLinkQuery,
} from "#db/stock/item-listings.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
} from "#db/stock/link-writes.ts";
import { stockPoolChoicesQuery } from "#db/stock/listing-links.ts";
import {
  clearStockRecordLinks,
  deleteStoredRow,
  findStockRow,
  type KeyedWrite,
  keyedSave,
  locationSummaryQuery,
  newScanTokenColumns,
  type RevisionChecked,
  readCheckedRowOn,
  revisionWrites,
  saveStockAttributesOn,
  statusCommand,
} from "#db/stock/revision-writes.ts";
import {
  commitStockItemMovementsOn,
  firstRowOn,
  recordMovement,
  unitStatusWrite,
} from "#db/stock/tx-writes.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { checkedOutQuantityOf } from "#shared/stock/allocations.ts";
import type { StockItemFieldsInput } from "#shared/stock/fields.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import {
  itemAllocationHold,
  itemTransitionBlockedByAllocations,
  type StockItemFacts,
  type StockItemSaveFailure,
  type StockItemTransition,
  type StockItemTransitionFailure,
  savedMovementOrNull,
  statusChangeOf,
  stockItemRefusalOrNull,
  stockItemValues,
} from "#shared/stock/items.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  stockKeyText,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";

const table = tables.stock_items;

export type StockItem = DecodedRowOf<"stock_items">;

/** An item to write. An update names the revision that its page read. A
 *  create names none. */
export type StockItemInput = StockItemFieldsInput & RevisionChecked;

const allRows = requestCachedTable(table, "id");

/** Every stock item row. */
export const getAllStockItems = (): Promise<StockItem[]> => allRows.getAll();

/** Narrow item fields for link pickers and Overview kit choices. */
export const itemLinkOptionsQuery = () =>
  from(table).sortedBy("id").pick("id", "name", "sku", "status");

/** Narrow item fields for image link pickers. */
export const getStockItemLinkOptions = (): Promise<
  Pick<StockItem, "id" | "name" | "sku" | "status">[]
> => readRows(itemLinkOptionsQuery());

const locationChoicesQuery = () =>
  from(tables.stock_locations).pick("id", "path");

export type StockItemChoices = {
  readonly checkedOut: number;
  readonly locations: readonly LocationPathRow[];
  readonly pools: readonly LinkOptionChoice[];
};

/** Read location paths and pool names on the primary for the item form. */
export const stockItemChoices = async (
  id?: number,
): Promise<StockItemChoices> => {
  const [locations, pools, active] = await readBatchPrimary([
    locationChoicesQuery(),
    stockPoolChoicesQuery(),
    ...(id === undefined
      ? ([] as const)
      : ([
          itemActiveAllocationRowsQuery(id).pick("quantity", "status"),
        ] as const)),
  ]);
  return {
    checkedOut: checkedOutQuantityOf(active ?? []),
    locations: inTreeOrder(locations),
    pools,
  };
};

/** One item by id, or null when it is gone. */
export const getStockItem = findStockRow(table);

export const readStockItemOn = readCheckedRowOn(table);

type SkuWrite = KeyedWrite<"stock_items", "skuIndex">;

const saveBySku = keyedSave(
  table,
  "skuIndex",
  "sku_taken",
  newScanTokenColumns,
);

/** The location, quantity, mode, revision, and status before a save. */
type StoredItem = Pick<
  StockItem,
  "locationId" | "quantity" | "revision" | "status" | "trackingMode"
>;

/** The values of a save with a default for each one that it left out. */
type SavedValues = ReturnType<typeof stockItemValues>;

const poolProbeOf = (poolId: number | null | undefined) =>
  poolId === null || poolId === undefined
    ? ([] as const)
    : ([recordsOf(tables.stock_pools).byId(poolId).probe()] as const);

/** The facts that the rules of a save read, from the write transaction. */
const savedFacts = async (
  tx: TxScope,
  id: number | null,
  input: Pick<StockItemInput, "locationId" | "poolId">,
  values: SavedValues,
  stored: StoredItem | undefined,
): Promise<StockItemFacts> => {
  const locationQuery = locationSummaryQuery(input.locationId);
  const poolProbe = poolProbeOf(input.poolId);
  const base = {
    quantity: values.quantity,
    status: stored?.status ?? STOCK_ITEM_MACHINE.start,
    storedLocationId: stored?.locationId ?? null,
    storedQuantity: stored?.quantity ?? null,
    storedTrackingMode: stored?.trackingMode ?? null,
    trackingMode: values.trackingMode,
  };
  const finish = (
    locations: readonly NonNullable<StockItemFacts["location"]>[],
    poolRows: readonly unknown[] | undefined,
    extra: Pick<
      StockItemFacts,
      "hasMultiUnitAccessoryLink" | "hasMultiUnitListingLink"
    > &
      Partial<StockItemFacts>,
  ): StockItemFacts => ({
    ...base,
    ...extra,
    location: locations[0] ?? null,
    poolMissing: poolRows !== undefined && poolRows.length === 0,
  });
  if (id === null) {
    const [locations, poolRows] = await readBatchOn(tx, [
      locationQuery,
      ...poolProbe,
    ]);
    return finish(locations, poolRows, {
      hasMultiUnitAccessoryLink: false,
      hasMultiUnitListingLink: false,
    });
  }
  const [locations, activeRows, multiAcc, multiList, poolRows] =
    await readBatchOn(tx, [
      locationQuery,
      activeAllocationsWithWindowsQuery([id]),
      multiUnitAccessoryLinkQuery(id).probe(),
      multiUnitListingLinkQuery(id).probe(),
      ...poolProbe,
    ]);
  return finish(locations, poolRows, {
    ...itemAllocationFactsFromRows(activeRows, id, settingsRead.timezone),
    hasMultiUnitAccessoryLink: multiAcc.length > 0,
    hasMultiUnitListingLink: multiList.length > 0,
  });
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
      poolId: input.poolId ?? null,
      revision,
      sku,
      weightG: input.weightG,
      widthMm: input.widthMm,
    },
    key: sku,
  };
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
              .pick(
                "locationId",
                "quantity",
                "revision",
                "status",
                "trackingMode",
              ),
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
    const refusal = stockItemRefusalOrNull(
      await savedFacts(tx, id, input, values, stored),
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

/** Look up an existing movement row by client idempotency key on an open tx. */
export const findMovementByIdempotencyKey = (
  tx: TxScope,
  idempotencyKey: string,
) =>
  firstRowOn(
    tx,
    from(tables.stock_movements)
      .where({ idempotencyKey })
      .pick("fromStatus", "kind", "stockItemId", "toLocationId", "toStatus"),
  );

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
    return (
      STOCK_ITEM_MACHINE.moveOrRefusal(fromStatus, command.event) ===
      prior.toStatus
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
  check: async (tx, id, next, stored, command) => {
    const retireReads = STOCK_ITEM_MACHINE.deletable(next)
      ? ([
          directKitLinks(id).probe(),
          itemListingLinksQuery(id).probe(),
        ] as const)
      : ([] as const);
    const [active, kitLinks, listingLinks] = await readBatchOn(tx, [
      itemAllocationStatusesQuery(id),
      ...retireReads,
    ]);
    if (
      itemTransitionBlockedByAllocations(
        stored.status,
        itemAllocationHold(active),
        command.event,
      )
    ) {
      return "has_active_allocations";
    }
    if (kitLinks && kitLinks.length > 0) return "has_kit_links";
    return listingLinks && listingLinks.length > 0 ? "has_listing_links" : null;
  },
  machine: STOCK_ITEM_MACHINE,
  replay: replayTransitionOn,
  rows: recordsOf(table),
  target: "stock_item",
  written: async (tx, item, stored, command) => {
    await recordMovement(
      tx,
      item,
      statusChangeOf(stored, command.idempotencyKey),
    );
    if (
      item.trackingMode === UNIT_TRACKING_MODE &&
      item.status === "available" &&
      (await existsOn(
        tx,
        from(tables.stock_allocations).where({
          status: "reserved",
          stockItemId: item.id,
        }),
      ))
    ) {
      const [reserved] = firstOf(
        await commitStockItemMovementsOn(tx, [
          unitStatusWrite(item, "reserved"),
        ]),
        `Stock item ${item.id} left its transaction`,
      );
      return reserved;
    }
    return item;
  },
});

/** Delete one item, its terminal allocations, history, and record links. */
export const deleteStockItem = deleteStoredRow({
  before: (id) => [
    deleteFrom(tables.stock_allocations).where({ stockItemId: id }),
    deleteFrom(tables.stock_movements).where({ stockItemId: id }),
    ...clearStockRecordLinks("stock_item", id),
  ],
  machine: STOCK_ITEM_MACHINE,
  remove: deleteFrom(table),
  rows: recordsOf(table),
});
