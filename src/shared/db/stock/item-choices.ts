/** Stock item choices and the details that identify an item. */
import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { checkedOutQuantitiesQuery } from "#db/stock/allocations/on-hand.ts";
import type {
  LinkOptionChoice,
  LocationPathRow,
  StockMemberSummary,
} from "#db/stock/link-writes.ts";
import { inTreeOrder } from "#shared/stock/hierarchy.ts";

export type StockItemSummary = Pick<
  DecodedRowOf<"stock_items">,
  "id" | "name" | "quantity" | "sku" | "status"
> &
  Pick<StockMemberSummary, "locationPath">;

export const itemAtLocation = (
  item: Node<"stock_items", { location: object }>,
) => ({
  id: item.id,
  locationPath: item.location.path,
  name: item.name,
  sku: item.sku,
});

export type StockItemChoices = {
  readonly checkedOut: number;
  readonly locations: readonly LocationPathRow[];
  readonly pools: readonly LinkOptionChoice[];
};

/** Read location paths, pool names and the item's checked-out count. */
export const stockItemChoices = async (
  id?: number,
): Promise<StockItemChoices> => {
  const [locations, pools, checkedOutRows] = await readBatchPrimary([
    from(tables.stock_locations).pick("id", "path"),
    from(tables.stock_pools).sortedBy("id").pick("id", "name"),
    ...(id === undefined
      ? ([] as const)
      : ([checkedOutQuantitiesQuery([id])] as const)),
  ]);
  return {
    checkedOut: Number(checkedOutRows?.[0]?.quantity ?? 0),
    locations: inTreeOrder(locations),
    pools,
  };
};

export const listingChoicesQuery = () =>
  from(tables.listings).sortedBy("id").pick("id", "name");
