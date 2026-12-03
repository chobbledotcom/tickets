// effects: pure
/**
 * What the rows of the manual-add form bill. The server records the sale legs
 * from these rules, and the running total in the browser shows the same sum.
 */

import { compact } from "#fp";
import {
  assessListingGross,
  type ListingGross,
} from "#shared/tax/assessment.ts";
import type { TaxAssessment, TaxPolicy } from "#shared/tax/types.ts";

/** One listing row of the form, as the bill reads it. */
export type BillRow = {
  listingId: number;
  /** Booked quantity. 0 when the row books nothing. */
  quantity: number;
  /** The agreed per-unit price the operator typed, or null when blank. */
  agreedPrice: number | null;
  /** The row's usual per-unit price: its package path's, or the listing's. */
  usualPrice: number;
};

/** The per-unit price a row bills: the agreed price, or else the usual
 * price. */
export const billedUnitPrice = (
  row: Pick<BillRow, "agreedPrice" | "usualPrice">,
): number => row.agreedPrice ?? row.usualPrice;

/** What a row adds to its listing's gross. A row books nothing below a
 * quantity of 1. */
const grossOrNull = (row: BillRow): ListingGross | null =>
  row.quantity >= 1
    ? { gross: row.quantity * billedUnitPrice(row), listingId: row.listingId }
    : null;

/** The tax assessment of the rows, which holds the total the attendee owes. */
export const assessBillRows = (
  rows: readonly BillRow[],
  policy: TaxPolicy,
): TaxAssessment => assessListingGross(compact(rows.map(grossOrNull)), policy);
