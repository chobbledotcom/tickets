import { hmacHashSync } from "#crypto/hashing.ts";
import { logActivities } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { hasRefundWork } from "#db/payment-admit-move.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import { readBatchOn } from "#db/read.ts";
import { equal, not, plus } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement, SqlStatement } from "#db/sql.ts";
import { reservationReads } from "#db/stock/booking-availability.ts";
import { warehouseReads } from "#db/stock/holds.ts";
import { activeStockOrders } from "#db/stock/reservations.ts";
import { insertInto, update } from "#db/write.ts";
import { byId, requiredMapValue } from "#fp";
import { nowIso } from "#shared/now.ts";
import { firstOf } from "#shared/required-value.ts";
import { nameActivity } from "#shared/rest/record.ts";
import {
  RESERVE_ACTION,
  type ReservationCommand,
  type ReservationLine,
  type ReservationStock,
  type StockWindow,
  stockWindowOrNull,
} from "#shared/stock/booking-availability.ts";
import { freeStockQuantity } from "#shared/stock/holds.ts";
import { kitPartsFor } from "#shared/stock/kit-counts.ts";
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

const target = (item: ReservationStock, quantity: number) => ({
  free: freeStockQuantity(item, Number(item.peak)),
  id: item.id,
  name: item.name,
  quantity,
  revision: item.revision,
  sku: item.sku,
});

export const reviewedChoices = (
  line: Slot,
  items: readonly ReservationStock[],
  links: Parameters<typeof kitPartsFor>[0],
) => {
  const catalogue = byId(items);
  const partsFor = kitPartsFor(links.filter((part) => part.requiredInKit));
  return items
    .filter((item) => item.root)
    .map((item) => {
      const root = target(item, 1);
      const kit = partsFor(item.id)
        .map(({ id, required }) =>
          target(requiredMapValue(catalogue, id), required),
        )
        .toSorted((a, b) => a.id - b.id);
      const reserveKey =
        root.free > 0
          ? reservationKey(line, [root, ...kit], Boolean(item.needed))
          : null;
      return { ...item, kit, limit: root.free, reserveKey, rootTarget: root };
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

/** A reservation changes the item revision, not its physical status. */
const recordChange = async (
  tx: TxScope,
  items: readonly { id: number; name: string }[],
  write: SqlStatement,
  verb: string,
) => {
  const bump = update(tables.stock_items, (row) => ({
    revision: plus(row.revision, 1),
  }));
  await tx.batch([write, bump.where({ id: items.map((item) => item.id) })]);
  const activities = items.map(({ name }) => ({
    message: nameActivity(STOCK_ITEM_ACTIVITY_NAME, name, verb),
  }));
  await logActivities(activities, tx);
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
  { bookingId, stockItemId, reserveKey, quantity, includeKit },
) => {
  const line = await warehouseRow(tx, liveBooking(attendeeId, bookingId));
  if (typeof line === "string") return line;
  const timezone = settingsRead.timezone;
  const window = stockWindowOrNull(todayDateInTz(timezone), timezone)(line);
  if (!window) return "refused";
  const slot = { ...line, window };
  const [items, links] = await readBatchOn(
    tx,
    reservationReads(line.listingId, window, stockItemId),
  );
  const [choice] = reviewedChoices(slot, items, links);
  if (!choice || choice.reserveKey !== reserveKey) return "refused";
  const targets = includeKit
    ? [choice.rootTarget, ...choice.kit]
    : [choice.rootTarget];
  if (targets.some((part) => quantity > Math.floor(part.free / part.quantity)))
    return "refused";
  const created = nowIso();
  const rows = targets.map((item) => ({
    created,
    firstDay: window.firstDay,
    itemRevision: item.revision,
    lastDay: window.lastDay,
    listingAttendeeId: bookingId,
    quantity: item.quantity * quantity,
    revision: 1,
    status: STOCK_ALLOCATION_MACHINE.start,
    stockItemId: item.id,
    updatedAt: created,
  }));
  const write = insertInto(
    allocations,
    firstOf(rows, "Missing reservation item"),
  );
  return recordChange(tx, targets, write, `reserved for booking #${bookingId}`);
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
    [claim],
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
