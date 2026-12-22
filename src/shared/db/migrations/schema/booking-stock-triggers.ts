// effects: pure
import { ATTENDEE } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  type SqlStatement,
  sql,
  sqlCommas,
  sqlLiteral,
  sqlName,
} from "#db/sql.ts";
import { BOOKING_STOCK_CONFLICT } from "#db/transaction-error.ts";
import { CLAIM_MIRROR } from "#payment/admit-move.ts";
import { ACTIVE_ALLOCATION_STATUSES } from "#shared/stock/machines.ts";
import type { Trigger } from "./types.ts";

const activeStatuses = sqlCommas(ACTIVE_ALLOCATION_STATUSES.map(sqlLiteral));
const lineHasStock = (lineId: SqlStatement) =>
  sql`EXISTS (SELECT 1 FROM stock_allocations AS allocation
       WHERE allocation.listing_attendee_id = ${lineId}
         AND allocation.status IN (${activeStatuses}))`;

const refuse = sql`RAISE(ABORT, ${sqlLiteral(BOOKING_STOCK_CONFLICT)})`;
const lineId = sql`OLD.id`;
const bookingUses = {
  listing_attendees: ["id", "attendee_id"],
  stock_allocations: ["listing_attendee_id", "status"],
};

/** The provider claim must fail before any money moves. The ledger also
 * refuses direct reversals outside the provider flow. */
const refundGuard = (
  table: string,
  columns: string[],
  event: SqlStatement,
  attendee: SqlStatement,
): Trigger => {
  const name = `trg_${table}_reserved_stock`;
  return {
    name,
    sql: sql`CREATE TRIGGER IF NOT EXISTS ${sqlName(name)}
${event} AND EXISTS (SELECT 1 FROM listing_attendees AS booking
  WHERE booking.attendee_id = ${attendee} AND ${lineHasStock(sql`booking.id`)})
BEGIN SELECT ${refuse}; END`,
    table,
    uses: { ...bookingUses, [table]: columns },
  };
};

export const BOOKING_STOCK_TRIGGERS: Trigger[] = [
  {
    name: "trg_listing_attendees_stock_delete",
    sql: sql`CREATE TRIGGER IF NOT EXISTS trg_listing_attendees_stock_delete
AFTER DELETE ON listing_attendees
BEGIN
  SELECT CASE WHEN ${lineHasStock(lineId)} THEN ${refuse} END;
  DELETE FROM stock_allocations WHERE listing_attendee_id = OLD.id;
END`,
    table: "listing_attendees",
    uses: bookingUses,
  },
  {
    name: "trg_listing_attendees_stock_update",
    sql: sql`CREATE TRIGGER IF NOT EXISTS trg_listing_attendees_stock_update
BEFORE UPDATE OF quantity, start_at, end_at, listing_id, attendee_id, parent_listing_id, package_group_id ON listing_attendees
WHEN (NEW.quantity <= 0 OR NEW.listing_id != OLD.listing_id
  OR NEW.attendee_id != OLD.attendee_id OR NEW.parent_listing_id != OLD.parent_listing_id
  OR NEW.package_group_id != OLD.package_group_id
  OR DATE(NEW.start_at) IS NOT DATE(OLD.start_at)
  OR DATE(NEW.end_at) IS NOT DATE(OLD.end_at)) AND ${lineHasStock(lineId)}
BEGIN SELECT ${refuse}; END`,
    table: "listing_attendees",
    uses: {
      ...bookingUses,
      listing_attendees: [
        ...bookingUses.listing_attendees,
        "quantity",
        "start_at",
        "end_at",
        "listing_id",
        "parent_listing_id",
        "package_group_id",
      ],
    },
  },
  {
    name: "trg_listings_stock_schedule",
    sql: sql`CREATE TRIGGER IF NOT EXISTS trg_listings_stock_schedule
BEFORE UPDATE OF listing_type, duration_days, customisable_days ON listings
WHEN (NEW.listing_type != OLD.listing_type OR
  (NEW.listing_type = 'daily' AND NEW.customisable_days = 0 AND
    (OLD.customisable_days != 0 OR NEW.duration_days != OLD.duration_days)))
AND EXISTS (SELECT 1 FROM listing_attendees AS booking
  WHERE booking.listing_id = OLD.id AND ${lineHasStock(sql`booking.id`)}
    AND (NEW.listing_type != OLD.listing_type OR
      DATE(booking.end_at) IS NOT DATE(booking.start_at, '+' || NEW.duration_days || ' days')))
BEGIN SELECT ${refuse}; END`,
    table: "listings",
    uses: {
      ...bookingUses,
      listing_attendees: ["id", "listing_id", "start_at", "end_at"],
      listings: ["id", "listing_type", "duration_days", "customisable_days"],
    },
  },
  refundGuard(
    "processed_payments",
    ["protected_state", "attendee_id"],
    sql`BEFORE UPDATE OF protected_state ON processed_payments
WHEN NEW.protected_state = ${sqlLiteral(CLAIM_MIRROR)}`,
    sql`NEW.attendee_id`,
  ),
  refundGuard(
    "transfers",
    ["kind", "source_type", "source_id", "dest_type", "dest_id"],
    sql`BEFORE INSERT ON transfers
WHEN (NEW.kind = ${sqlLiteral(KIND.refundCash)} AND NEW.source_type = ${sqlLiteral(ATTENDEE)}
   OR NEW.kind = ${sqlLiteral(KIND.refundSale)} AND NEW.dest_type = ${sqlLiteral(ATTENDEE)})`,
    sql`CASE WHEN NEW.source_type = ${sqlLiteral(ATTENDEE)} THEN NEW.source_id ELSE NEW.dest_id END`,
  ),
];

/** A return or cancellation keeps both records. Only deletion removes the link. */
export const TRANSFERRED_HOLD_DELETE: Trigger = {
  name: "trg_stock_allocations_hold_delete",
  sql: sql`CREATE TRIGGER IF NOT EXISTS trg_stock_allocations_hold_delete
AFTER DELETE ON stock_allocations
BEGIN DELETE FROM stock_holds WHERE allocation_id = OLD.id; END`,
  table: "stock_allocations",
  uses: { stock_allocations: ["id"], stock_holds: ["allocation_id"] },
};
