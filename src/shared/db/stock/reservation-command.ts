import { hmacHashSync } from "#crypto/hashing.ts";
import { logActivities } from "#db/activity-log.ts";
import {
  queryAllPrimary,
  queryOnePrimary,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { hasRefundWork } from "#db/payment-admit-move.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import { equal, not, plus } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import { reservationReads } from "#db/stock/booking-availability.ts";
import { warehouseReads } from "#db/stock/holds.ts";
import { activeStockOrders } from "#db/stock/reservations.ts";
import { insertInto, update, type Write } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf } from "#shared/required-value.ts";
import { nameActivity } from "#shared/rest/record.ts";
import {
  planReservation,
  RESERVE_ACTION,
  type ReservationCommand,
  type ReservationLine,
  type ReservationRequest,
  reservationChoiceFor,
  reservationRows,
  type StockWindow,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

type Slot = ReservationLine & { window: StockWindow };
type Target = { id: number; revision: number; quantity: number };

/** The key includes the parts even when staff can choose the item alone. */
export const reservationKey = (
  line: Slot,
  targets: readonly Target[],
  needed: boolean,
) =>
  hmacHashSync(
    JSON.stringify([
      RESERVE_ACTION,
      line.attendeeId,
      line.bookingId,
      line.listingId,
      line.quantity,
      line.startAt,
      line.endAt,
      line.window.firstDay,
      line.window.lastDay,
      needed,
      targets.map(({ id, revision, quantity }) => [id, revision, quantity]),
    ]),
  );

export const reviewedChoices = (
  line: Slot,
  ...[items, links]: Parameters<typeof reservationChoiceFor>
) => {
  const choiceFor = reservationChoiceFor(items, links);
  return items
    .filter((item) => item.root)
    .map((item) => {
      const choice = choiceFor(item);
      const reserveKey =
        choice.limit > 0
          ? reservationKey(line, choice.targets, Boolean(item.needed))
          : null;
      return { ...item, ...choice, reserveKey };
    });
};

const bookingFields = columnsNamed([
  "attendeeId",
  "listingId",
  "quantity",
  "startAt",
  "endAt",
]);
const liveBooking = (attendeeId: number, id: number) =>
  activeStockOrders()
    .where({ attendeeId, id })
    .where(() => not(hasRefundWork(attendeeId)))
    .select((line) => ({
      ...bookingFields(line),
      bookingId: line.id,
      date: line.listing.date,
    }));

const allocations = tables.stock_allocations;
const reservationFields = [
  "id",
  "listingAttendeeId",
  "stockItemId",
  "quantity",
  "firstDay",
  "lastDay",
  "revision",
  "status",
] as const;

const forCustomer =
  (attendeeId: number) =>
  ({ listingAttendee }: { listingAttendee: Node<"listing_attendees"> }) =>
    equal(listingAttendee.attendeeId, attendeeId);

const history = (attendeeId: number) =>
  from(allocations, { listingAttendee: {} })
    .where(forCustomer(attendeeId))
    .sortedBy("id");

export const currentReservations = (attendeeId: number, bookingId: number) =>
  queryAllPrimary(
    history(attendeeId)
      .where({ listingAttendeeId: bookingId })
      .pick(...reservationFields),
  );

/** A refund can remove a line from the choices but not its cancelled rows. */
export const listReservations = async (attendeeId: number) => {
  const lines = activeStockOrders()
    .where({ attendeeId })
    .sortedBy("id")
    .select((line) => ({
      ...bookingFields(line),
      date: line.listing.date,
      listingAttendeeId: line.id,
    }));
  const [bookings, reservations] = await readBatchPrimary([
    lines,
    history(attendeeId).pick(...reservationFields),
  ]);
  return { bookings, reservations };
};

/** A reservation changes the item revision, not its physical status. */
const recordChange = async (
  tx: TxScope,
  items: readonly { id: number; name: string }[],
  write: Write<"stock_allocations">,
  verb: string,
) => {
  const bump = update(tables.stock_items, (row) => ({
    revision: plus(row.revision, 1),
  }));
  const [rows] = await readBatchOn(tx, [
    write.returning(...reservationFields),
    bump.where({ id: items.map((item) => item.id) }),
  ]);
  const activities = items.map(({ name }) => ({
    message: nameActivity(STOCK_ITEM_ACTIVITY_NAME, name, verb),
  }));
  await logActivities(activities, tx);
  return rows;
};

/** A disabled warehouse cannot render the Stock tab for a retry. */
const warehouseRow = async <Row>(tx: TxScope, read: RowsStatement<Row>) => {
  const result = await warehouseReads(tx, [read]);
  if (!result.ok) return result.error;
  const [[row = "refused" as const]] = result.value;
  return row;
};

type ApiChoice = Extract<ReservationRequest, { includeKit: boolean }>;
type Reserve =
  | Extract<ReservationCommand, { action: "reserve" }>
  | (ApiChoice & { action: "reserve"; reviewKey: string });

const prepare = async (
  tx: TxScope | undefined,
  attendeeId: number,
  command: ReservationRequest,
) => {
  const { bookingId, stockItemId } = command;
  const read = liveBooking(attendeeId, bookingId);
  const line = tx ? await warehouseRow(tx, read) : await queryOnePrimary(read);
  if (!line) return "refused";
  if (typeof line === "string") return line;
  const timezone = settingsRead.timezone;
  const window = stockWindowOrNull(todayDateInTz(timezone), timezone)(line);
  if (!window) return "refused";
  const slot = { ...line, window };
  const reads = reservationReads(line.listingId, window, stockItemId);
  const [items, links] = tx
    ? await readBatchOn(tx, reads)
    : await readBatchPrimary(reads);
  const [choice] = reviewedChoices(slot, items, links);
  if (!choice?.reserveKey) return "refused";
  const targets = planReservation(choice, command);
  return targets ? { reserveKey: choice.reserveKey, slot, targets } : "refused";
};

/** A form lets staff choose the quantity. The API reviews an exact request. */
const reviewKey = (key: string, { includeKit, quantity }: ApiChoice) =>
  hmacHashSync(JSON.stringify(["reserve-api", key, quantity, includeKit]));

export const reviewReservation = async (
  attendeeId: number,
  request: ApiChoice,
) => {
  const plan = await prepare(undefined, attendeeId, request);
  if (typeof plan === "string") return plan;
  const { slot, targets, reserveKey } = plan;
  return {
    bookingQuantity: slot.quantity,
    firstDay: slot.window.firstDay,
    items: targets.map(({ id, quantity, sku }) => ({
      quantity,
      sku,
      stockItemId: id,
    })),
    lastDay: slot.window.lastDay,
    listingId: slot.listingId,
    reviewKey: reviewKey(reserveKey, request),
  };
};

const reserve = async (tx: TxScope, attendeeId: number, command: Reserve) => {
  const plan = await prepare(tx, attendeeId, command);
  if (typeof plan === "string") return plan;
  const matches =
    "reviewKey" in command
      ? command.reviewKey === reviewKey(plan.reserveKey, command)
      : command.reserveKey === plan.reserveKey;
  if (!matches) return "refused";
  const rows = reservationRows(
    plan.targets,
    command.bookingId,
    plan.slot.window,
    nowIso(),
  );
  const write = insertInto(
    allocations,
    firstOf(rows, "Missing reservation item"),
  );
  const verb = `reserved for booking #${command.bookingId}`;
  return recordChange(tx, plan.targets, write, verb);
};

const cancel = async (
  tx: TxScope,
  attendeeId: number,
  {
    bookingId,
    reservationId,
    revision,
  }: Extract<ReservationCommand, { action: "cancel" }>,
) => {
  const read = from(allocations, { listingAttendee: {}, stockItem: {} })
    .where({ id: reservationId, listingAttendeeId: bookingId })
    .where(forCustomer(attendeeId))
    .select((row) => ({
      id: row.stockItemId,
      name: row.stockItem.name,
      revision: row.revision,
      status: row.status,
    }));
  const claim = await warehouseRow(tx, read);
  if (typeof claim === "string") return claim;
  const plan = STOCK_ALLOCATION_MACHINE.plan(claim, {
    event: "cancel",
    revision,
  });
  if (!plan.ok) return "refused";
  const write = update(allocations, {
    ...plan.value,
    updatedAt: nowIso(),
  }).where({ id: reservationId, revision });
  return recordChange(
    tx,
    [claim],
    write,
    `reservation cancelled for booking #${bookingId}`,
  );
};

export const changeReservation = (
  attendeeId: number,
  command: ReservationCommand | Reserve,
) =>
  withTransaction((tx) =>
    command.action === RESERVE_ACTION
      ? reserve(tx, attendeeId, command)
      : cancel(tx, attendeeId, command),
  );
