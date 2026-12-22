import { inStatement, type ValuesStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, typedSql } from "#db/sql.ts";
import { reservedUnits } from "#db/stock/reservations.ts";

/** The roots and every item that their kits reach in one direction. */
export const kitIds = (
  roots: number | ValuesStatement<number>,
  direction: "parents" | "accessories" | "required" | "requiredParents",
  proposedItem?: number,
) => {
  const parent = sql`link.parent_item_id`;
  const accessory = sql`link.accessory_item_id`;
  const up = direction === "parents" || direction === "requiredParents";
  return typedSql<ValuesStatement<number>>(sql`WITH RECURSIVE kit(id) AS (
    ${typeof roots === "number" ? sql`VALUES (${roots})` : roots}
    ${proposedItem === undefined ? sql`` : sql`UNION SELECT ${proposedItem}`}
    UNION
    SELECT ${up ? parent : accessory} FROM stock_item_accessories AS link
    JOIN kit ON ${up ? accessory : parent} = kit.id
    ${direction === "required" || direction === "requiredParents" ? sql`WHERE link.required_in_kit = 1` : sql``}
  ) SELECT id FROM kit`);
};

const bookingRoots = (
  direct: ValuesStatement<number>,
  listingAttendeeId?: number[],
) => {
  if (!listingAttendeeId) return direct;
  const claims = reservedUnits()
    .where({ listingAttendeeId })
    .values((row) => row.stockItemId);
  return typedSql<typeof direct>(sql`${direct} UNION ${claims}`);
};

export const listingKit = (
  listingId: number | number[],
  proposedItem?: number,
  bookingIds?: number[],
) => {
  const links = from(tables.stock_item_listings).where({ listingId });
  const ids = kitIds(
    bookingRoots(
      links.values((link) => link.stockItemId),
      bookingIds,
    ),
    "required",
    proposedItem,
  );
  return { ids, links };
};

export const inKit = (ids: SqlStatement) => (item: Node<"stock_items">) =>
  inStatement(item.id, ids);

export const kitItems = (ids: SqlStatement) =>
  from(tables.stock_items).where(inKit(ids));

export const kitLinks = (ids: SqlStatement) =>
  from(tables.stock_item_accessories)
    .where((part) => inStatement(part.parentItemId, ids))
    .pick(
      "parentItemId",
      "accessoryItemId",
      "quantityRequired",
      "requiredInKit",
    );

export const poolsForListings = (listingId: number | number[]) =>
  from(tables.stock_pool_listings, { pool: {} })
    .where({ listingId })
    .sortedBy("poolId")
    .select((link) => ({
      listingId: link.listingId,
      poolId: link.poolId,
      poolName: link.pool.name,
      quantityRequired: link.quantityRequired,
    }));

/** An item that staff want to add can itself require a kit. */
export const bookingCoverageReads = (
  listingIds: number[],
  bookingIds: number[],
  proposedItem?: number,
) => {
  const { ids, links } = listingKit(listingIds, proposedItem, bookingIds);
  return [
    kitItems(ids).pick("id", "name", "sku"),
    links.pick("listingId", "stockItemId", "quantityRequired"),
    kitLinks(ids),
    poolsForListings(listingIds),
  ] as const;
};
