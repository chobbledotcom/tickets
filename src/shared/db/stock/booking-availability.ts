import { hmacHash } from "#crypto/hashing.ts";
import {
  greaterThan,
  inQuery,
  inStatement,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { itemAtLocation } from "#db/stock/item-choices.ts";
import { listingKit } from "#db/stock/kit-reads.ts";
import { linkedPoolIds } from "#db/stock/pool-listings.ts";
import { reservationFacts } from "#db/stock/reservations.ts";
import {
  STOCK_PAGE_SIZE,
  type StockCheck,
} from "#shared/stock/booking-availability.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";

const choices = async ({ listingId, selection }: StockCheck) => {
  const items = from(tables.stock_items, { location: {} });
  if (selection.mode === "sku") {
    const skuIndex = await hmacHash(stockKeyText(selection.sku));
    return items.where({ skuIndex });
  }
  const page = items.where((item) => greaterThan(item.id, selection.after));
  if (selection.mode === "all") return page;
  return page.where((item) =>
    or(
      inStatement(item.id, listingKit(listingId).ids),
      inQuery(item.poolId, linkedPoolIds(listingId)),
    ),
  );
};

/** The hold total and stock status come from one read. Do not load hold names. */
export const availabilityQuery = async (check: StockCheck) => {
  const page = await choices(check);
  const facts = reservationFacts(check.listingId, check.window);
  return page
    .sortedBy("id")
    .limit(STOCK_PAGE_SIZE + 1)
    .select((item) => ({
      ...itemAtLocation(item),
      ...facts(item),
      quantity: item.quantity,
    }));
};
