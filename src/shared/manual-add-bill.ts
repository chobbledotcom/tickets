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

/** The units and per-unit price that a row bills. */
export type BilledUnits = { quantity: number; unitPrice: number };

/** What a row bills, or null when it bills nothing. A booked row bills its
 * quantity at the agreed price, or else at its usual price. */
export const billedUnitsOrNull = (row: BillRow): BilledUnits | null =>
  row.quantity >= 1
    ? { quantity: row.quantity, unitPrice: row.agreedPrice ?? row.usualPrice }
    : null;

const grossOrNull = (row: BillRow): ListingGross | null => {
  const billed = billedUnitsOrNull(row);
  return billed === null
    ? null
    : { gross: billed.quantity * billed.unitPrice, listingId: row.listingId };
};

/** The tax assessment of the rows, which holds the total the attendee owes. */
export const assessBillRows = (
  rows: readonly BillRow[],
  policy: TaxPolicy,
): TaxAssessment => assessListingGross(compact(rows.map(grossOrNull)), policy);
