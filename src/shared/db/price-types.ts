// effects: pure
/**
 * The price-dimension keys every `listing_prices` row carries. The
 * base-mirror sync and the group overrides both read these values from here,
 * so neither module has to import the other.
 */

import { type DayPrices, parseDayPrices } from "#types";

export const PRICE_TYPE_BASE = "base";
export const PRICE_TYPE_DAY_COUNT = "day_count";
export const PRICE_TYPE_GROUP = "group";
export const PRICE_TYPE_GROUP_DAY = "group_day";

/** Fold `day_count` rows into a validated {@link DayPrices} map. */
export const dayPricesFromRows = (
  rows: readonly { priceId: string; unitPrice: number }[],
): DayPrices =>
  parseDayPrices(
    Object.fromEntries(rows.map((row) => [Number(row.priceId), row.unitPrice])),
  );
