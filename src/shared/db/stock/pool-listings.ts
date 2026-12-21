import { orderedNameRows, recordsOf } from "#db/record-table.ts";
import { inQuery, notEqual, notInQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { pairLinkOps } from "#db/stock/link-writes.ts";
import {
  listingKeys,
  listingLinkCommands,
  listingPair,
  namedListings,
} from "#db/stock/listing-links.ts";
import { insertInto } from "#db/write.ts";
import {
  type PoolSupplyCounts,
  poolSupplyCounts,
} from "#shared/stock/pools.ts";

const table = tables.stock_pool_listings;
const pools = recordsOf(tables.stock_pools);
export type StockPoolListing = DecodedRowOf<"stock_pool_listings">;
export type StockPoolListingMember = StockPoolListing & {
  readonly listingName: string;
};
export type ListingPoolMember = StockPoolListing &
  PoolSupplyCounts & { readonly poolName: string };

const keys = listingKeys(table, (poolId) => ({ poolId }));
const ops = pairLinkOps(table, { listing: {}, pool: {} }, keys.pair, (link) =>
  listingPair(link.pool, link),
);

export const poolListingLinks = {
  ops,
  ...listingLinkCommands({
    checkAttach: (_, duplicate) =>
      duplicate ? ("listing_already_attached" as const) : null,
    exists: (id) => pools.byId(id).probe(),
    insert: (row: StockPoolListing) => insertInto(table, row),
    ops,
    parent: (id) => pools.byId(id).pick("id", "name"),
    row: keys.row,
    scope: keys.scope,
    table: table.name,
  }),
};

export const poolListingsQuery = (poolId: number) =>
  namedListings(
    from(table, { listing: {} }).where(keys.parent(poolId)),
    (link) => ({
      poolId: link.poolId,
    }),
  );

export const linkedPoolIds = (listingId: number) =>
  from(table)
    .where({ listingId })
    .values((link) => link.poolId);

export const poolSupplyQuery = (listingId?: number) =>
  from(tables.stock_items)
    .where((item) =>
      listingId === undefined
        ? notEqual(item.poolId, null)
        : inQuery(item.poolId, linkedPoolIds(listingId)),
    )
    .pick("poolId", "quantity", "status", "trackingMode");

type Member = Pick<
  DecodedRowOf<"stock_items">,
  "poolId" | "quantity" | "status" | "trackingMode"
>;

export const totalsByPool = (items: readonly Member[]) => {
  const groups = Map.groupBy(items, (item) => item.poolId);
  return (id: number) => {
    const members = groups.get(id) ?? [];
    return { memberCount: members.length, ...poolSupplyCounts(members) };
  };
};

export const poolsForListings = (listingId: number | number[]) =>
  from(table, { pool: {} })
    .where({ listingId })
    .sortedBy("poolId")
    .select((link) => ({
      listingId: link.listingId,
      poolId: link.poolId,
      poolName: link.pool.name,
      quantityRequired: link.quantityRequired,
    }));

export const listingPoolReads = (listingId: number) =>
  [
    poolsForListings(listingId),
    orderedNameRows(
      from(tables.stock_pools).where((pool) =>
        notInQuery(pool.id, linkedPoolIds(listingId)),
      ),
    ),
    poolSupplyQuery(listingId),
  ] as const;
