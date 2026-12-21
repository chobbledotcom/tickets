import { hmacHash } from "#crypto/hashing.ts";
import {
  among,
  greaterThan,
  idAmong,
  inQuery,
  inStatement,
  or,
  type ValuesStatement,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { sql, typedSql } from "#db/sql.ts";
import { HOLD_COLUMNS, liveHoldRows } from "#db/stock/hold-reads.ts";
import { itemAtLocation, locatedItems } from "#db/stock/item-choices.ts";
import { kitIds, kitLinks, listingKit } from "#db/stock/kit-reads.ts";
import { linkedPoolIds } from "#db/stock/pool-listings.ts";
import { reservationFacts } from "#db/stock/reservations.ts";
import {
  STOCK_PAGE_SIZE,
  type StockCheck,
  type StockGaps,
  type StockWindow,
} from "#shared/stock/booking-availability.ts";
import { stockKeyText } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const neededFor = (listingId: number) => (item: Node<"stock_items">) =>
  or(
    inStatement(item.id, listingKit(listingId).ids),
    inQuery(item.poolId, linkedPoolIds(listingId)),
  );

const choices = async ({ selection }: StockCheck, gaps: StockGaps | null) => {
  const items = from(tables.stock_items).as("candidate");
  if (selection.mode === "sku") {
    const skuIndex = await hmacHash(stockKeyText(selection.sku));
    return items.where({ skuIndex });
  }
  const page = items.where((item) => greaterThan(item.id, selection.after));
  if (!gaps) return page;
  return page.where((item) =>
    or(
      among(item.id, [...gaps.items.keys()]),
      among(item.poolId, [...gaps.pools.keys()]),
    ),
  );
};

/** Read each part once, even if several choices need it. */
export const reservationReads = (
  listingId: number,
  window: StockWindow,
  roots: number | ValuesStatement<number>,
  replacedHoldId?: number,
) => {
  const ids = kitIds(roots, "required");
  const facts = reservationFacts(window, replacedHoldId);
  const needed = neededFor(listingId);
  return [
    locatedItems
      .where((item) => inStatement(item.id, ids))
      .select((item) => ({
        ...itemAtLocation(item),
        ...facts(item),
        needed: needed(item),
        poolId: item.poolId,
        root: idAmong(item.id, roots),
      })),
    kitLinks(ids),
  ] as const;
};

export const availabilityReads = async (
  check: StockCheck,
  gaps: StockGaps | null,
) => {
  const choicesForLine = await choices(check, gaps);
  const page = choicesForLine
    .sortedBy("id")
    .limit(STOCK_PAGE_SIZE + 1)
    .pick("id");
  // The page limit belongs to the roots, not the recursive kit query.
  const roots = typedSql<ValuesStatement<number>>(
    sql`SELECT id FROM (${page})`,
  );
  const reads = reservationReads(check.listingId, check.window, roots);
  if (check.selection.mode !== "sku") return reads;
  const today = todayDateInTz(settingsRead.timezone);
  const holds = liveHoldRows(today, roots)
    .sortedBy("id")
    .pick(...HOLD_COLUMNS);
  return [...reads, holds] as const;
};
