// effects: pure
import * as v from "valibot";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { dailyBookingSpan } from "#shared/dates.ts";
import { itemAt } from "#shared/required-value.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import {
  effectiveStockStatus,
  freeStockQuantity,
} from "#shared/stock/holds.ts";
import { MAX_STOCK_SKU_LENGTH } from "#shared/stock/primitives.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

const fixedDay = (date: string, timezone: string) =>
  parseDateStringOrThrow(
    date.length === 10 ? date : utcToLocalInput(date, timezone).slice(0, 10),
    "the listing date",
  );

const firstDayLeftOrNull = (
  today: DateString,
  start: DateString,
  lastDay: DateString | null = null,
) => {
  if ((lastDay ?? start) < today) return null;
  return start > today ? start : today;
};

/** All live holds started by today. The first remaining day has the least free stock.
 * A past booking has no day to check. */
export const stockCheckDayOrNull =
  (today: DateString, timezone: string) =>
  ({ date, startAt, endAt }: BookingPeriod): DateString | null => {
    if (startAt) {
      const { start, lastDay } = dailyBookingSpan(startAt, endAt);
      return firstDayLeftOrNull(today, start, lastDay);
    }
    return date ? firstDayLeftOrNull(today, fixedDay(date, timezone)) : today;
  };

const SearchFields = v.object({
  after: v.optional(PositiveIntSchema),
  all: v.optional(v.literal("1")),
  booking: PositiveIntSchema,
  sku: v.optional(
    v.pipe(v.string(), v.trim(), v.maxLength(MAX_STOCK_SKU_LENGTH)),
  ),
});
const searchKeys = Object.keys(SearchFields.entries);
const Search = v.pipe(
  SearchFields,
  v.check(
    ({ sku, after, all }) =>
      sku === undefined || (after === undefined && all === undefined),
  ),
);

const INVALID = { kind: "invalid" } as const;
type Selection = {
  readonly bookingId: number;
  readonly mode: "needed" | "all" | "sku";
  readonly sku: string;
  readonly after: number;
};
type Line = {
  bookingId: number;
  listingId: number;
  checkDay: DateString | null;
};
export type StockCheck = {
  kind: "check";
  selection: Selection;
  listingId: number;
  day: DateString;
};
type NoCheck = { kind: "idle" } | typeof INVALID;

/** Only a booking from this customer's current lines can select a listing or date. */
export const stockCheck = (
  query: URLSearchParams,
  lines: readonly Line[],
): StockCheck | NoCheck => {
  if (!searchKeys.some((key) => query.has(key))) return { kind: "idle" };
  if (searchKeys.some((key) => query.getAll(key).length > 1)) return INVALID;
  const parsed = v.safeParse(Search, Object.fromEntries(query));
  if (!parsed.success) return INVALID;
  const { booking, sku, all, after } = parsed.output;
  const line = lines.find((line) => line.bookingId === booking);
  if (!line?.checkDay) return INVALID;
  return {
    day: line.checkDay,
    kind: "check",
    listingId: line.listingId,
    selection: {
      after: after ?? 0,
      bookingId: booking,
      mode: sku ? "sku" : all || sku === "" ? "all" : "needed",
      sku: sku ?? "",
    },
  };
};

export const STOCK_PAGE_SIZE = 20;

type StockRow = Pick<
  StockMeasureItem,
  "id" | "name" | "quantity" | "sku" | "status"
> & {
  readonly locationPath: string;
  readonly held: number | bigint;
};

const availableItem = (item: StockRow) => {
  const held = Number(item.held);
  return {
    ...item,
    free: Math.max(0, freeStockQuantity(item, held)),
    held,
    status: effectiveStockStatus(item.status, held > 0),
  };
};

export type BookingAvailability =
  | NoCheck
  | (Selection & {
      readonly kind: "results";
      readonly items: readonly ReturnType<typeof availableItem>[];
      readonly next: number | undefined;
    });

export const availabilityPage = (
  selection: Selection,
  rows: readonly StockRow[],
): BookingAvailability => {
  const more = rows.length > STOCK_PAGE_SIZE;
  const items = (more ? rows.slice(0, STOCK_PAGE_SIZE) : rows).map(
    availableItem,
  );
  return {
    ...selection,
    items,
    kind: "results",
    next: more
      ? itemAt(items, STOCK_PAGE_SIZE - 1, "Missing last stock item").id
      : undefined,
  };
};
