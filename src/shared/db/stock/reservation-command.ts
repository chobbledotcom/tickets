import { hmacHashSync } from "#crypto/hashing.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { hasRefundWork } from "#db/payment-admit-move.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { equal, not, plus } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { warehouseReads } from "#db/stock/holds.ts";
import { activeStockOrders, reservationFacts } from "#db/stock/reservations.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { insertInto, update } from "#db/write.ts";
import { nowIso } from "#shared/now.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import {
  RESERVE_ACTION,
  type ReservationCommand,
  type ReservationLine,
  type StockWindow,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

type Unit = {
  id: number;
  revision: number;
  eligible: boolean;
  status: string;
  held: number | bigint;
  reserved: boolean;
};

/** Bind the reviewed choice to the live slot and item. */
export const reviewedUnit =
  (line: ReservationLine & { window: StockWindow }) =>
  <Row extends Unit>(item: Row) => ({
    ...item,
    reserveKey:
      item.eligible &&
      item.status === "available" &&
      !item.held &&
      !item.reserved
        ? hmacHashSync(
            JSON.stringify([
              RESERVE_ACTION,
              line.attendeeId,
              line.bookingId,
              line.listingId,
              line.quantity,
              line.startAt,
              line.window.firstDay,
              line.window.lastDay,
              item.id,
              item.revision,
            ]),
          )
        : null,
  });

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
const logItem = logNameActivity(STOCK_ITEM_ACTIVITY_NAME);

/** A reservation changes the item revision, not its physical status. */
const recordChange = async (
  tx: TxScope,
  item: { id: number; name: string },
  write: SqlStatement,
  verb: string,
) => {
  const bump = update(tables.stock_items, (row) => ({
    revision: plus(row.revision, 1),
  }));
  await tx.batch([write, bump.where({ id: item.id })]);
  await logItem(item.name, verb, tx);
  return "written" as const;
};

/** A disabled warehouse cannot render the Stock tab for a retry. */
const warehouseRow = async <Row>(tx: TxScope, read: RowsStatement<Row>) => {
  const result = await warehouseReads(tx, [read]);
  if (!result.ok) return result.error;
  const [[row = "refused" as const]] = result.value;
  return row;
};

type ReservationWrite<Action extends ReservationCommand["action"]> = (
  tx: TxScope,
  attendeeId: number,
  command: Extract<ReservationCommand, { action: Action }>,
) => Promise<"written" | "refused" | "warehouse_disabled">;

const reserve: ReservationWrite<"reserve"> = async (
  tx,
  attendeeId,
  { bookingId, stockItemId, reserveKey },
) => {
  const line = await warehouseRow(tx, liveBooking(attendeeId, bookingId));
  if (typeof line === "string") return line;
  const timezone = settingsRead.timezone;
  const window = stockWindowOrNull(todayDateInTz(timezone), timezone)(line);
  if (!window) return "refused";
  const facts = reservationFacts(line.listingId, window);
  const read = from(tables.stock_items)
    .where({ id: stockItemId })
    .select((item) => ({ id: item.id, name: item.name, ...facts(item) }));
  const item = await firstRowOn(tx, read);
  if (
    !item ||
    reviewedUnit({ ...line, window })(item).reserveKey !== reserveKey
  )
    return "refused";
  const created = nowIso();
  const write = insertInto(allocations, [
    {
      created,
      firstDay: window.firstDay,
      itemRevision: item.revision,
      lastDay: window.lastDay,
      listingAttendeeId: bookingId,
      revision: 1,
      status: STOCK_ALLOCATION_MACHINE.start,
      stockItemId,
      updatedAt: created,
    },
  ]);
  return recordChange(tx, item, write, `reserved for booking #${bookingId}`);
};

const cancel: ReservationWrite<"cancel"> = async (
  tx,
  attendeeId,
  { bookingId, reservationId, revision },
) => {
  const read = from(allocations, { listingAttendee: {}, stockItem: {} })
    .where({ id: reservationId, listingAttendeeId: bookingId })
    .where((row) => equal(row.listingAttendee.attendeeId, attendeeId))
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
    claim,
    write,
    `reservation cancelled for booking #${bookingId}`,
  );
};

export const changeReservation = (
  attendeeId: number,
  command: ReservationCommand,
) =>
  withTransaction((tx) =>
    command.action === RESERVE_ACTION
      ? reserve(tx, attendeeId, command)
      : cancel(tx, attendeeId, command),
  );
