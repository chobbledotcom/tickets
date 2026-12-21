import { hmacHash } from "#crypto/hashing.ts";
import {
  equal,
  greaterThan,
  inQuery,
  inStatement,
  or,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { sql, typedSql } from "#db/sql.ts";
import { itemAtLocation, locatedItems } from "#db/stock/item-choices.ts";
import { kitIds, kitLinks, listingKit } from "#db/stock/kit-reads.ts";
import { linkedPoolIds } from "#db/stock/pool-listings.ts";
import { reservationFacts } from "#db/stock/reservations.ts";
import {
  STOCK_PAGE_SIZE,
  type StockCheck,
  type StockWindow,
} from "#shared/stock/booking-availability.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const neededFor = (listingId: number) => (item: Node<"stock_items">) =>
  or(
    inStatement(item.id, listingKit(listingId).ids),
    inQuery(item.poolId, linkedPoolIds(listingId)),
  );

const choices = async ({ listingId, selection }: StockCheck) => {
  const items = from(tables.stock_items).as("candidate");
  if (selection.mode === "sku") {
    const skuIndex = await hmacHash(stockKeyText(selection.sku));
    return items.where({ skuIndex });
  }
  const page = items.where((item) => greaterThan(item.id, selection.after));
  if (selection.mode === "all") return page;
  return page.where(neededFor(listingId));
};

/** Read each part once, even if several choices need it. */
export const reservationReads = (
  listingId: number,
  window: StockWindow,
  roots: number | ValuesStatement<number>,
) => {
  const ids = kitIds(roots, "required");
  const facts = reservationFacts(window);
  const needed = neededFor(listingId);
  return [
    locatedItems
      .where((item) => inStatement(item.id, ids))
      .select((item) => ({
        ...itemAtLocation(item),
        ...facts(item),
        needed: needed(item),
        root:
          typeof roots === "number"
            ? equal(item.id, roots)
            : inQuery(item.id, roots),
      })),
    kitLinks(ids),
  ] as const;
};

export const availabilityReads = async (check: StockCheck) => {
  const choicesForLine = await choices(check);
  const page = choicesForLine
    .sortedBy("id")
    .limit(STOCK_PAGE_SIZE + 1)
    .pick("id");
  // The page limit belongs to the roots, not the recursive kit query.
  return reservationReads(
    check.listingId,
    check.window,
    typedSql<ValuesStatement<number>>(sql`SELECT id FROM (${page})`),
  );
};
