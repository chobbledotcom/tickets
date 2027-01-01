// effects: pure
import * as v from "valibot";
import type { BookingPeriod } from "#booking/timing.ts";
import { byId, requiredMapValue } from "#fp";
import { dailyBookingSpan } from "#shared/dates/index.ts";
import { mapDefinedBy } from "#shared/fp/records.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { itemAt, requireValue } from "#shared/required-value.ts";
import { utcToLocalInput } from "#shared/timezone/index.ts";
import {
  type DateString,
  IsoDateSchema,
  parseDateStringOrThrow,
} from "#shared/validation/date-string.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import type { StockMeasureItem } from "./calculators.ts";
import {
  effectiveStockStatus,
  freeStockQuantity,
  type StockHold,
} from "./holds.ts";
import {
  type BookingNeeds,
  kitPartsFor,
  type NeededItem,
  type NeededPool,
  requiredLinks,
} from "./kit-counts.ts";
import { STOCK_ALLOCATION_MACHINE } from "./machines.ts";
import {
  MAX_STOCK_QUANTITY,
  MAX_STOCK_SKU_LENGTH,
  PositiveWholeNumber,
} from "./primitives.ts";
import {
  HandoverActionSchema,
  type HandoverTarget,
  handoverTargetList,
  hasReturnDestinations,
  ReservationReviewKey,
  ReturnDestination,
} from "./reservation-wire.ts";
import { RevisionSchema } from "./revision.ts";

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
const reservationFields = {
  ...bookingFields,
  reservationId: PositiveIntSchema,
  revision: PositiveIntSchema,
};
const handoverFields = {
  ...reservationFields,
  itemRevision: PositiveIntSchema,
};

const BulkHandoverTarget = v.strictObject({
  destination: v.optional(ReturnDestination),
  itemRevision: RevisionSchema,
  reservationId: PositiveWholeNumber,
  revision: RevisionSchema,
});

const bulkTargetField = v.pipe(
  v.string(),
  v.transform(parseJsonOrNull),
  handoverTargetList(BulkHandoverTarget),
  v.transform((rows): HandoverTarget[] => rows),
);

const returnDestinationField = v.pipe(
  v.string(),
  v.transform(parseJsonOrNull),
  ReturnDestination,
);

const actionForm = <Action extends string, Fields extends v.ObjectEntries>(
  action: Action,
  fields: Fields,
) => v.strictObject({ ...fields, action: v.literal(action) });

const handoverActions = <
  Fields extends v.ObjectEntries,
  Base extends v.ObjectEntries,
>(
  fields: Fields,
  baseFields: Base,
) =>
  [
    actionForm("check_out", fields),
    actionForm("return", { ...fields, destination: returnDestinationField }),
    v.pipe(
      actionForm("bulk_handover", {
        ...baseFields,
        event: HandoverActionSchema,
        targets: bulkTargetField,
      }),
      v.check((row) =>
        hasReturnDestinations(
          requireValue(row.event, "Missing handover event"),
          requireValue(row.targets, "Missing handover targets"),
        ),
      ),
    ),
  ] as const;

export const ReservationForm = v.pipe(
  v.variant("action", [
    actionForm(RESERVE_ACTION, {
      ...stockFields,
      checkout: v.optional(v.literal("1")),
      includeKit: kitField,
      reserveKey: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    }),
    actionForm("reviewHold", transferFields),
    actionForm("transfer", {
      ...transferFields,
      reviewKey: ReservationReviewKey,
    }),
    actionForm("cancel", reservationFields),
    actionForm("reviewLoss", reservationFields),
    actionForm("mark_lost", {
      ...reservationFields,
      previewToken: ReservationReviewKey,
    }),
    ...handoverActions(handoverFields, bookingFields),
  ]),
  v.transform(({ csrfToken: _, ...command }) =>
    "holdId" in command
      ? { ...command, includeKit: Boolean(command.includeKit) }
      : command,
  ),
);

const deliveryBaseFields = {
  csrfToken: v.string(),
  date: IsoDateSchema,
  selectedDate: v.optional(v.string()),
};
const deliveryHandoverFields = {
  ...deliveryBaseFields,
  itemRevision: PositiveIntSchema,
  reservationId: PositiveIntSchema,
  revision: PositiveIntSchema,
};

export const DeliveryStockForm = v.pipe(
  v.variant("action", [
    ...handoverActions(deliveryHandoverFields, deliveryBaseFields),
  ]),
  v.transform((form) => {
    const { csrfToken: _, ...command } = form;
    return command;
  }),
);
type DeliveryStockCommand = v.InferOutput<typeof DeliveryStockForm>;

export const handoverEventAndTargets = (
  command: HandoverCommand | BulkHandoverCommand | DeliveryStockCommand,
) => {
  const isBulk = command.action === "bulk_handover";
  return {
    event: isBulk ? command.event : command.action,
    isBulk,
    targets: isBulk ? command.targets : [command],
  };
};
type FormCommand<Action extends string> = Extract<
  v.InferOutput<typeof ReservationForm>,
  { action: Action }
>;
export type ReservationCommand = FormCommand<"reserve" | "cancel">;
export type HandoverCommand = FormCommand<"check_out" | "return">;
export type BulkHandoverCommand = FormCommand<"bulk_handover">;
export type LossCommand = FormCommand<"reviewLoss" | "mark_lost">;

const ViewFields = v.object({
  after: v.optional(PositiveIntSchema),
  all: v.optional(v.literal("1")),
  sku: v.optional(
    v.pipe(v.string(), v.trim(), v.maxLength(MAX_STOCK_SKU_LENGTH)),
  ),
});
const viewKeys = Object.keys(ViewFields.entries);
const SearchFields = v.object({
  ...ViewFields.entries,
  booking: PositiveIntSchema,
});
const searchKeys = Object.keys(SearchFields.entries);
type View = v.InferOutput<typeof ViewFields>;
const validSearch = ({ sku, after, all }: View) =>
  sku === undefined || (after === undefined && all === undefined);
const Search = v.pipe(
  SearchFields,
  v.check((request) => validSearch(request)),
);

const INVALID = { kind: "invalid" } as const;
type Selection = {
  readonly bookingId: number;
  readonly mode: "needed" | "all" | "sku";
  readonly sku: string;
  readonly after: number;
};

const viewFor = ({ sku, after, all }: View): Omit<Selection, "bookingId"> => ({
  after: after ?? 0,
  mode: sku ? "sku" : all || sku === "" ? "all" : "needed",
  sku: sku ?? "",
});

export const stockView = ({
  mode,
  sku,
  after,
}: Omit<Selection, "bookingId">): string =>
  new URLSearchParams({
    ...(mode === "sku" && { sku }),
    ...(mode === "all" && { all: "1" }),
    ...(after && { after: String(after) }),
  }).toString();

/** Each key can occur once. Only the command can select the booking. */
export const StockView = v.pipe(
  v.string(),
  v.transform((value) => new URLSearchParams(value)),
  v.check(
    (query) => query.size === viewKeys.filter((key) => query.has(key)).length,
  ),
  v.transform(
    (query): Record<string, string | undefined> => Object.fromEntries(query),
  ),
  ViewFields,
  v.check(validSearch),
  v.transform(viewFor),
  v.transform(stockView),
);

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
type StockLine = ReservationLine & { window: StockWindow | null };

const requestedStock = (
  query: URLSearchParams,
  lines: readonly StockLine[],
): v.InferOutput<typeof Search> | NoCheck => {
  if (!searchKeys.some((key) => query.has(key))) {
    const [only, other] = lines.filter((line) => line.window !== null);
    return only && !other ? { booking: only.bookingId } : { kind: "idle" };
  }
  if (searchKeys.some((key) => query.getAll(key).length > 1)) return INVALID;
  const parsed = v.safeParse(Search, Object.fromEntries(query));
  return parsed.success ? parsed.output : INVALID;
};

/** Only a booking from this customer's current lines can select a listing or date. */
export const stockCheck = (
  query: URLSearchParams,
  lines: readonly StockLine[],
): StockCheck | NoCheck => {
  const request = requestedStock(query, lines);
  if ("kind" in request) return request;
  const line = lines.find((line) => line.bookingId === request.booking);
  if (!line?.window) return INVALID;
  return {
    ...line,
    kind: "check",
    selection: { ...viewFor(request), bookingId: request.booking },
    window: line.window,
  };
};

export const STOCK_PAGE_SIZE = 20;

type ReservationStock = Pick<
  StockMeasureItem,
  "id" | "name" | "quantity" | "sku" | "status" | "trackingMode"
> & {
  readonly locationPath: string;
  readonly checkoutPeak: number | bigint | null;
  readonly held: number | bigint;
  readonly occupied: number | bigint;
  readonly peak: number | bigint;
  readonly poolId: number | null;
  readonly revision: number;
  readonly root: boolean;
  readonly needed: boolean;
};

const target = (item: ReservationStock, quantity: number) => ({
  checkoutLimit: freeStockQuantity(
    item,
    Number(item.checkoutPeak ?? item.peak),
  ),
  free: freeStockQuantity(item, Number(item.peak)),
  id: item.id,
  name: item.name,
  quantity,
  revision: item.revision,
  sku: item.sku,
  trackingMode: item.trackingMode,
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
      checkout?: boolean | undefined;
      hold?: Pick<StockHold, "id" | "revision"> | undefined;
      stockItemId: number;
      quantity: number;
      includeKit: boolean;
    };

export const planReservation = (
  choice: StockRow,
  { quantity, includeKit, checkout }: ReservationRequest,
) => {
  if (quantity > (includeKit ? choice.kitLimit : choice.limit)) return null;
  const targets = includeKit ? choice.targets : [choice.targets[0]];
  if (
    checkout &&
    targets.some((item) => item.quantity * quantity > item.checkoutLimit)
  )
    return null;
  return targets.map((item) => ({
    ...item,
    quantity: item.quantity * quantity,
  }));
};

export const reservationRows = (
  targets: NonNullable<ReturnType<typeof planReservation>>,
  bookingId: number,
  { firstDay, lastDay }: StockWindow,
  created: string,
  checkout: boolean,
) =>
  targets.map((item) => ({
    created,
    firstDay,
    itemRevision: item.revision,
    lastDay,
    listingAttendeeId: bookingId,
    quantity: item.quantity,
    revision: 1,
    status: checkout
      ? ("checked_out" as const)
      : STOCK_ALLOCATION_MACHINE.start,
    stockItemId: item.id,
    updatedAt: created,
  }));

type StockGap = { readonly gap: number; readonly name: string };
export type StockGaps = {
  readonly items: ReadonlyMap<number, StockGap>;
  readonly pools: ReadonlyMap<number, StockGap>;
};

const outstanding = (rows: readonly (NeededItem | NeededPool)[]) =>
  mapDefinedBy(
    rows,
    (row) => row.id,
    ({ assigned, quantity, name }) =>
      quantity > assigned ? { gap: quantity - assigned, name } : undefined,
  );

export const stockGaps = (needs: BookingNeeds): StockGaps => {
  const { items, pools } =
    needs.kind === "items" ? needs : { items: [], pools: [] };
  return { items: outstanding(items), pools: outstanding(pools) };
};

const availableItem = (item: StockRow, gaps: StockGaps) => {
  const pool = item.poolId === null ? null : gaps.pools.get(item.poolId);
  const held = Number(item.held);
  return {
    ...item,
    free: freeStockQuantity(item, Number(item.occupied)),
    gap: (gaps.items.get(item.id)?.gap ?? 0) + (pool?.gap ?? 0),
    held,
    poolName: pool?.name ?? null,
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
  gaps: StockGaps,
): Extract<BookingAvailability, { kind: "results" }> => {
  const more = rows.length > STOCK_PAGE_SIZE;
  const page = more ? rows.slice(0, STOCK_PAGE_SIZE) : rows;
  const items = page.map((item) => availableItem(item, gaps));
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
