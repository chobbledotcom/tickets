// effects: pure
import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { dailyBookingSpan } from "#shared/dates.ts";
import { itemAt } from "#shared/required-value.ts";
import type { StockMeasureItem } from "#shared/stock/calculators.ts";
import {
  effectiveStockStatus,
  freeStockQuantity,
  type StockHold,
} from "#shared/stock/holds.ts";
import { kitPartsFor, requiredLinks } from "#shared/stock/kit-counts.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import {
  MAX_STOCK_QUANTITY,
  MAX_STOCK_SKU_LENGTH,
} from "#shared/stock/primitives.ts";
import { ReservationReviewKey } from "#shared/stock/reservation-wire.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import {
  type DateString,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";

export const fixedDay = (date: string, timezone: string) =>
  parseDateStringOrThrow(
    date.length === 10 ? date : utcToLocalInput(date, timezone).slice(0, 10),
    "the listing date",
  );

export type StockWindow = {
  day: DateString;
  firstDay: DateString | null;
  lastDay: DateString | null;
};

/** Do not backdate a promise or reserve a booking that has already ended. */
export const stockWindowOrNull =
  (today: DateString, timezone: string) =>
  ({ date, startAt, endAt }: BookingPeriod): StockWindow | null => {
    if (!startAt && !date) return { day: today, firstDay: null, lastDay: null };
    const span = startAt
      ? dailyBookingSpan(startAt, endAt)
      : { lastDay: null, start: fixedDay(date, timezone) };
    const lastDay = span.lastDay ?? span.start;
    const day = span.start > today ? span.start : today;
    return lastDay < day ? null : { day, firstDay: day, lastDay };
  };

export const RESERVE_ACTION = "reserve";
const bookingFields = { bookingId: PositiveIntSchema, csrfToken: v.string() };
const stockFields = {
  ...bookingFields,
  quantity: v.pipe(PositiveIntSchema, v.maxValue(MAX_STOCK_QUANTITY)),
  stockItemId: PositiveIntSchema,
};
const kitField = v.optional(v.literal("1"));
const transferFields = {
  ...stockFields,
  holdId: PositiveIntSchema,
  holdRevision: PositiveIntSchema,
  includeKit: kitField,
};
export const ReservationForm = v.pipe(
  v.variant("action", [
    v.strictObject({
      ...stockFields,
      action: v.literal(RESERVE_ACTION),
      includeKit: kitField,
      reserveKey: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    }),
    v.strictObject({ ...transferFields, action: v.literal("reviewHold") }),
    v.strictObject({
      ...transferFields,
      action: v.literal("transfer"),
      reviewKey: ReservationReviewKey,
    }),
    v.strictObject({
      ...bookingFields,
      action: v.literal("cancel"),
      reservationId: PositiveIntSchema,
      revision: PositiveIntSchema,
    }),
  ]),
  v.transform(({ csrfToken: _, ...command }) =>
    "holdId" in command
      ? { ...command, includeKit: Boolean(command.includeKit) }
      : command,
  ),
);
export type ReservationCommand = Extract<
  v.InferOutput<typeof ReservationForm>,
  { action: "reserve" | "cancel" }
>;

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
export type ReservationLine = BookingPeriod & {
  attendeeId: number;
  bookingId: number;
  listingId: number;
  quantity: number;
};
export type StockCheck = ReservationLine & {
  kind: "check";
  selection: Selection;
  window: StockWindow;
};
type NoCheck = { kind: "idle" } | typeof INVALID;

/** Only a booking from this customer's current lines can select a listing or date. */
export const stockCheck = (
  query: URLSearchParams,
  lines: readonly (ReservationLine & { window: StockWindow | null })[],
): StockCheck | NoCheck => {
  if (!searchKeys.some((key) => query.has(key))) return { kind: "idle" };
  if (searchKeys.some((key) => query.getAll(key).length > 1)) return INVALID;
  const parsed = v.safeParse(Search, Object.fromEntries(query));
  if (!parsed.success) return INVALID;
  const { booking, sku, all, after } = parsed.output;
  const line = lines.find((line) => line.bookingId === booking);
  if (!line?.window) return INVALID;
  return {
    ...line,
    kind: "check",
    selection: {
      after: after ?? 0,
      bookingId: booking,
      mode: sku ? "sku" : all || sku === "" ? "all" : "needed",
      sku: sku ?? "",
    },
    window: line.window,
  };
};

export const STOCK_PAGE_SIZE = 20;

type ReservationStock = Pick<
  StockMeasureItem,
  "id" | "name" | "quantity" | "sku" | "status" | "trackingMode"
> & {
  readonly locationPath: string;
  readonly held: number | bigint;
  readonly occupied: number | bigint;
  readonly peak: number | bigint;
  readonly revision: number;
  readonly root: boolean;
  readonly needed: boolean;
};

const target = (item: ReservationStock, quantity: number) => ({
  free: freeStockQuantity(item, Number(item.peak)),
  id: item.id,
  name: item.name,
  quantity,
  revision: item.revision,
  sku: item.sku,
});

export const reservationChoiceFor = (
  items: readonly ReservationStock[],
  links: Parameters<typeof kitPartsFor>[0],
) => {
  const catalogue = byId(items);
  const partsFor = kitPartsFor(requiredLinks(links));
  return (item: ReservationStock) => {
    const root = target(item, 1);
    const kit = partsFor(item.id)
      .map(({ id, required }) =>
        target(requiredMapValue(catalogue, id), required),
      )
      .toSorted((a, b) => a.id - b.id);
    const kitLimit = kit.reduce(
      (max, part) => Math.min(max, Math.floor(part.free / part.quantity)),
      root.free,
    );
    const targets = [root, ...kit] as const;
    return { kit, kitLimit, limit: root.free, targets };
  };
};

type StockRow = ReservationStock &
  ReturnType<ReturnType<typeof reservationChoiceFor>> & {
    readonly reserveKey: string | null;
  };

export type ReservationRequest =
  | Extract<ReservationCommand, { action: "reserve" }>
  | {
      bookingId: number;
      hold?: Pick<StockHold, "id" | "revision"> | undefined;
      stockItemId: number;
      quantity: number;
      includeKit: boolean;
    };

export const planReservation = (
  choice: StockRow,
  { quantity, includeKit }: ReservationRequest,
) => {
  if (quantity > (includeKit ? choice.kitLimit : choice.limit)) return null;
  const targets = includeKit ? choice.targets : [choice.targets[0]];
  return targets.map(({ id, name, quantity: perItem, revision, sku }) => ({
    id,
    name,
    quantity: perItem * quantity,
    revision,
    sku,
  }));
};

export const reservationRows = (
  targets: NonNullable<ReturnType<typeof planReservation>>,
  bookingId: number,
  { firstDay, lastDay }: StockWindow,
  created: string,
) =>
  targets.map((item) => ({
    created,
    firstDay,
    itemRevision: item.revision,
    lastDay,
    listingAttendeeId: bookingId,
    quantity: item.quantity,
    revision: 1,
    status: STOCK_ALLOCATION_MACHINE.start,
    stockItemId: item.id,
    updatedAt: created,
  }));

const availableItem = (item: StockRow) => {
  const held = Number(item.held);
  return {
    ...item,
    free: Math.max(0, freeStockQuantity(item, Number(item.occupied))),
    held,
    status: effectiveStockStatus(item.status, Boolean(item.occupied)),
  };
};

export type BookingAvailability =
  | NoCheck
  | (Selection & {
      readonly kind: "results";
      readonly holds: readonly StockHold[];
      readonly items: readonly ReturnType<typeof availableItem>[];
      readonly next: number | undefined;
    });

export const availabilityPage = (
  selection: Selection,
  rows: readonly StockRow[],
  holds: readonly StockHold[],
): BookingAvailability => {
  const more = rows.length > STOCK_PAGE_SIZE;
  const items = (more ? rows.slice(0, STOCK_PAGE_SIZE) : rows).map(
    availableItem,
  );
  return {
    ...selection,
    holds,
    items,
    kind: "results",
    next: more
      ? itemAt(items, STOCK_PAGE_SIZE - 1, "Missing last stock item").id
      : undefined,
  };
};
