import { unique } from "#fp";
import type { settlesSession } from "#routes/api/payment-processing/index.ts";
import type { PaymentResult } from "#routes/api/webhook-types.ts";
import { tlaRecords } from "#scripts/verify-models/data.ts";

/** The processed_payments row. `finalized` holds a booking, `failed` holds a
 * final handled outcome such as a refunded placeholder. */
export const ROW_STATES = ["none", "reserved", "finalized", "failed"] as const;
export type RowState = (typeof ROW_STATES)[number];

type Settles = typeof settlesSession;

/** The results that `processPaymentSession` can hold when it leaves each row
 * state, and so decide whether to write the receipt. This table is a
 * transcription: each row state names results that index.ts gives. The
 * receipt itself is observed only through `settlesSession`. The outcome
 * table in sealed-order-settled.test.ts checks which sessions keep a receipt
 * end to end, so it fails when a result here no longer leaves its row. */
const RESULTS_FOR_ROW: Record<RowState, readonly PaymentResult[]> = {
  failed: [
    // A refund that went through, such as a refunded placeholder.
    { error: "The payment was refunded.", refunded: true, success: false },
    // A session that the ledger already holds with no live booking. It
    // names no refund at all.
    {
      error: "This payment has already been processed.",
      status: 200,
      success: false,
    },
  ],
  // A booking.
  finalized: [
    { attendee: { id: 1 }, listingId: 1, success: true, ticketTokens: [] },
  ],
  // A refund that did not go through. The row is released for the retry.
  none: [{ error: "The refund failed.", refunded: false, success: false }],
  // Another delivery holds the reservation.
  reserved: [
    { error: "Another delivery is at work.", status: 409, success: false },
  ],
};

/** Whether the order gives way to a receipt after a row state. Every result
 * that leaves the same row must agree, so a rule that splits them stops the
 * producer. */
const writesReceiptAfter =
  (settles: Settles) =>
  (row: RowState): boolean => {
    const answers = new Set(RESULTS_FOR_ROW[row].map(settles));
    if (answers.size !== 1) {
      throw new Error(
        `The results that leave a ${row} row disagree on the receipt.`,
      );
    }
    return answers.has(true);
  };

/** The rows that a refunded rejected charge can leave after its own work, for
 * each row that it finds, before `keepRejectedOrderReceipt` writes the
 * receipt. An empty list keeps the order whole. This table is a
 * transcription of `settleRejectedCharge` in rejected-target.ts. The
 * interrupted and rejected cases in sealed-order-settled.test.ts check it end
 * to end. */
/* jscpd:ignore-start -- static data, not code */
const REJECTED_ROWS_AFTER: Record<RowState | "refund_pending", RowState[]> = {
  // The stored outcome makes the ghost durable. The resume finishes the money
  // records, so the row holds a final result.
  failed: ["failed"],
  // A booked session has no stored outcome and no ghost to resume.
  finalized: [],
  // The delivery reserves the row. A readable order stores the ghost and the
  // stored outcome in one transaction, then finishes the money records. An
  // order that cannot read as a booking gives the row back, so no ghost can
  // ever be stored.
  none: ["failed", "none"],
  refund_pending: ["failed"],
  // A racing delivery holds the row with no stored outcome. It reads the
  // buyer from the order, so the order stays whole.
  reserved: [],
};
/* jscpd:ignore-end */

export const REJECTED_RECEIPT_ROWS: readonly RowState[] = unique(
  Object.values(REJECTED_ROWS_AFTER).flat(),
);

/** The rows after which each writer replaces the order with a receipt. */
export type Receipts = {
  readonly rejected: readonly RowState[];
  readonly settled: readonly RowState[];
};

/** The receipt rows of the settled path, observed from the production rule,
 * beside the transcribed rows of the rejected path. */
export const receiptsWith = (
  settles: Settles,
  rejected: readonly RowState[] = REJECTED_RECEIPT_ROWS,
): Receipts => ({
  rejected,
  settled: ROW_STATES.filter(writesReceiptAfter(settles)),
});

const receiptFields = { rowBefore: "Str" } as const;

const receiptTable = (name: string, rows: readonly RowState[]): string =>
  tlaRecords(
    name,
    receiptFields,
    rows.map((rowBefore) => ({ rowBefore })),
  );

export const receiptTables = (receipts: Receipts): string[] => [
  receiptTable("ReceiptFacts", receipts.settled),
  receiptTable("RejectedReceiptFacts", receipts.rejected),
];
