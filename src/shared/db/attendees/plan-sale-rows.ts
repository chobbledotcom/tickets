/** The plan booking rows of a list of buyers, with the money facts that say
 * whether each sale completed. The read takes no encrypted column. */

import {
  BOOKING_ROW,
  pricePaidFromLedger,
  refundedFromLedger,
  refundedRowOf,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import type { BuyersPlanRead } from "#db/built-sites/claims.ts";
import { rowsForIds } from "#db/rows-for-ids.ts";
import { sql, sqlList } from "#db/sql.ts";
import type { Attendee } from "#types";

/** One booking row of a buyer on a plan listing. `id` is the buyer. */
export type PlanSaleRow = Pick<
  Attendee,
  | "id"
  | "listing_id"
  | "price_paid"
  | "quantity"
  | "refunded"
  | "remaining_balance"
>;

/** Every booking row of the buyers on the listings, in one read. */
export const getPlanSaleRows: BuyersPlanRead<PlanSaleRow[]> = async (
  attendeeIds,
  listingIds,
) => {
  const rows = await rowsForIds<{
    id: number;
    listing_id: number;
    price_paid: number;
    quantity: number;
    refunded: number;
    remaining_balance: number;
  }>(
    attendeeIds,
    (idSlots) =>
      sql`SELECT listingAttendee.attendee_id AS id, listingAttendee.listing_id,
                 listingAttendee.quantity,
                 ${pricePaidFromLedger(BOOKING_ROW)},
                 ${refundedFromLedger(refundedRowOf(BOOKING_ROW))},
                 ${remainingBalanceFromLedger(BOOKING_ROW.attendeeId)}
            FROM listing_attendees AS listingAttendee
           WHERE listingAttendee.attendee_id IN (${idSlots})
             AND listingAttendee.listing_id IN (${sqlList(listingIds)})`,
  );
  return rows.map((row) => ({
    ...row,
    price_paid: String(row.price_paid),
    refunded: Boolean(row.refunded),
  }));
};
