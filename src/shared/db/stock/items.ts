/**
 * Stock items table operations.
 *
 * An item keeps its SKU as sealed text and as a blind index, so no two items
 * share a SKU. A save reads the listing and the location that it names
 * inside its transaction. A parallel write cannot remove either between the
 * check and the write.
 */

import type { TxScope } from "#db/client.ts";
import { executeChangedRow } from "#db/guarded-writes.ts";
import { readBatchPrimary, readRows } from "#db/read.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  firstRowOn,
  type KeyedWrite,
  keyedSave,
  type RevisionChecked,
  readCheckedRowOn,
  revisionWrites,
} from "#db/stock/revision-writes.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import type { StockItemFieldsInput } from "#shared/stock/fields.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";
import {
  type StockItemFacts,
  type StockItemFailure,
  stockItemRefusalOrNull,
  stockItemValues,
} from "#shared/stock/items.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const table = tables.stock_items;

export type StockItem = DecodedRowOf<"stock_items">;

/** An item to write. An update names the revision that its page read. A
 *  create names none. */
export type StockItemInput = StockItemFieldsInput & RevisionChecked;

const allRows = requestCachedTable(table, "id");

/** Every item, for the JSON list. */
export const getAllStockItems = (): Promise<StockItem[]> => allRows.getAll();

export type StockItemListRow = Pick<
  StockItem,
  "id" | "itemKind" | "name" | "quantity" | "sku"
> & {
  readonly listingName: string | null;
  readonly locationPath: string;
};

/** The stock list reads each item and its labels in the same statement. */
export const getStockItemList = (): Promise<StockItemListRow[]> =>
  readRows(
    from(table, { listing: {}, location: {} })
      .sortedBy("id")
      .select((item) => ({
        id: item.id,
        itemKind: item.itemKind,
        listingName: item.listing.name,
        locationPath: item.location.path,
        name: item.name,
        quantity: item.quantity,
        sku: item.sku,
      })),
  );

/** Read just the labels on the primary, not a cache of the catalogue. */
export const stockItemChoices = async () => {
  const [listings, locations] = await readBatchPrimary([
    from(tables.listings).sortedBy("id").pick("id", "name"),
    from(tables.stock_locations).pick("id", "path"),
  ]);
  return { listings: listings.toReversed(), locations: inTreeOrder(locations) };
};

/** One item by id, or null when it is gone. */
export const getStockItem = (id: number): Promise<StockItem | null> =>
  recordsOf(table).find(id);

export const readStockItemOn = readCheckedRowOn(table);

type SkuWrite = KeyedWrite<"stock_items", "skuIndex">;

const saveBySku = keyedSave(table, "skuIndex", "sku_taken");

/** The location and the revision of an item before its save. */
type StoredItem = Pick<StockItem, "locationId" | "revision">;

/** Whether the listing that a save names exists. Null when it names none. */
const listingFact = async (
  tx: TxScope,
  listingId: number | null,
): Promise<StockItemFacts["listing"]> => {
  if (listingId === null) return null;
  const found = await existsOn(
    tx,
    from(tables.listings).where({ id: listingId }),
  );
  return found ? "found" : "missing";
};

/** The values of a save with a default for each one that it left out. */
type SavedValues = ReturnType<typeof stockItemValues>;

/** The facts that the rules of a save read, from the write transaction. */
const savedFacts = async (
  tx: TxScope,
  locationId: number,
  values: SavedValues,
  stored: StoredItem | undefined,
): Promise<StockItemFacts> => {
  const location = await firstRowOn(
    tx,
    from(tables.stock_locations).where({ id: locationId }).pick("id", "status"),
  );
  return {
    listing: await listingFact(tx, values.listingId),
    location: location ?? null,
    quantity: values.quantity,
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

/** The create and the update of an item. Each one checks the rules and then
 *  writes. */
export const stockItemWrites = revisionWrites({
  read: async (tx, id) => {
    const stored: StoredItem | undefined =
      id === null
        ? undefined
        : await firstRowOn(
            tx,
            from(table).where({ id }).pick("locationId", "revision"),
          );
    return { stored };
  },
  save: async (
    tx,
    id,
    input: StockItemInput,
    { stored },
    revision,
  ): Promise<Result<StockItem, StockItemFailure>> => {
    const values = stockItemValues(input);
    const refusal = stockItemRefusalOrNull(
      await savedFacts(tx, input.locationId, values, stored),
    );
    if (refusal !== null) return errorResult(refusal);
    return saveBySku(id, skuWrite(input, values, revision), tx);
  },
});

/** Delete one item. */
export const deleteStockItem = async (
  id: number,
): Promise<Result<null, "notFound">> =>
  (await executeChangedRow(deleteFrom(table).where({ id })))
    ? okResult(null)
    : errorResult("notFound");
