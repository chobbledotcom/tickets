/** The plan booking rows of a list of buyers, with the money facts that say
 * whether each sale completed. The read takes no encrypted column. */

import {
  BOOKING_ROW,
  pricePaidFromLedger,
  refundedFromLedger,
  refundedRowOf,
  remainingBalanceFromLedger,
} from "#db/attendees/select.ts";
import { sql } from "#db/sql.ts";
import { buyerPlanPart } from "#features/built-sites/claims.ts";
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

type StoredPlanSale = Omit<PlanSaleRow, "price_paid" | "refunded"> & {
  price_paid: number;
  refunded: number;
};

/** Include refunded rows: a site on one of them still serves the buyer. */
export const planSaleRowsPart = buyerPlanPart(
  (buyers, plans) =>
    sql`SELECT listingAttendee.attendee_id AS id, listingAttendee.listing_id,
                 listingAttendee.quantity,
                 ${pricePaidFromLedger(BOOKING_ROW)},
                 ${refundedFromLedger(refundedRowOf(BOOKING_ROW))},
                 ${remainingBalanceFromLedger(BOOKING_ROW.attendeeId)}
            FROM listing_attendees AS listingAttendee
           WHERE listingAttendee.attendee_id IN (${buyers})
             AND listingAttendee.listing_id IN (${plans})`,
  (rows: StoredPlanSale[]) =>
    rows.map(
      (row): PlanSaleRow => ({
        ...row,
        price_paid: String(row.price_paid),
        refunded: Boolean(row.refunded),
      }),
    ),
);
