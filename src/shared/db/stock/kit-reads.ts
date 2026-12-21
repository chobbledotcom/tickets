import { inStatement, type ValuesStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";

/** The roots and every item that their kits reach in one direction. */
export const kitIds = (
  roots: number | ValuesStatement<number>,
  direction: "parents" | "accessories" | "required",
  proposedItem?: number,
) => {
  const parent = sql`link.parent_item_id`;
  const accessory = sql`link.accessory_item_id`;
  const up = direction === "parents";
  return sql`WITH RECURSIVE kit(id) AS (
    ${typeof roots === "number" ? sql`VALUES (${roots})` : roots}
    ${proposedItem === undefined ? sql`` : sql`UNION SELECT ${proposedItem}`}
    UNION
    SELECT ${up ? parent : accessory} FROM stock_item_accessories AS link
    JOIN kit ON ${up ? accessory : parent} = kit.id
    ${direction === "required" ? sql`WHERE link.required_in_kit = 1` : sql``}
  ) SELECT id FROM kit`;
};

export const listingKit = (
  listingId: number | number[],
  proposedItem?: number,
) => {
  const links = from(tables.stock_item_listings).where({ listingId });
  const ids = kitIds(
    links.values((link) => link.stockItemId),
    "required",
    proposedItem,
  );
  return { ids, links };
};

/** An item that staff want to add can itself require a kit. */
export const bookingItemReads = (
  listingId: number[],
  proposedItem?: number,
) => {
  const { ids, links } = listingKit(listingId, proposedItem);
  return [
    from(tables.stock_items)
      .where((item) => inStatement(item.id, ids))
      .pick("id", "name", "sku"),
    links.pick("listingId", "stockItemId", "quantityRequired"),
    from(tables.stock_item_accessories)
      .where((part) => inStatement(part.parentItemId, ids))
      .pick(
        "parentItemId",
        "accessoryItemId",
        "quantityRequired",
        "requiredInKit",
      ),
  ] as const;
};
