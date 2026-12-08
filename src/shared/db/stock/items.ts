/**
 * Stock items table operations.
 *
 * An item keeps its SKU as sealed text and as a blind index, so no two items
 * share a SKU. A save reads the listing and the location that it names
 * inside its transaction. A parallel write cannot remove either between the
 * check and the write.
 */

import { execute, resultRows, type TxScope } from "#db/client.ts";
import { existsOn, recordsOf } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  firstRowOn,
  type KeyedWrite,
  keyedSave,
  type RevisionChecked,
  revisionWrites,
} from "#db/stock/revision-writes.ts";
import { type ListingCheck, refusalWhileRows } from "#db/subscriptions.ts";
import { requestCachedTable } from "#db/table-cache.ts";
import { deleteFrom } from "#db/write.ts";
import { t } from "#i18n";
import { errorResult, type Result } from "#shared/result.ts";
import type { StockItemFieldsInput } from "#shared/stock/fields.ts";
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

/** Every item, for the list page and the JSON list. */
export const getAllStockItems = (): Promise<StockItem[]> => allRows.getAll();

/** One item by id, or null when it is gone. */
export const getStockItem = (id: number): Promise<StockItem | null> =>
  recordsOf(table).find(id);

/** The refusal of a listing delete while a stock item names the listing.
 *  The item keeps its link, so the operator gives it another listing or
 *  deletes it first. */
export const stockListingRefusal: ListingCheck = refusalWhileRows(
  (listingId) => from(table).where({ listingId }).probe(),
  () => t("error.listing_has_stock"),
);

type SkuWrite = KeyedWrite<"stock_items", "skuIndex">;

const saveBySku = keyedSave(table, "skuIndex", "sku_index", "sku_taken");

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
  const [location] = resultRows(
    await tx.execute(
      from(tables.stock_locations)
        .where({ id: locationId })
        .pick("id", "status"),
    ),
  );
  return {
    itemKind: values.itemKind,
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
export const deleteStockItem = (id: number): Promise<unknown> =>
  execute(deleteFrom(table).where({ id }));
