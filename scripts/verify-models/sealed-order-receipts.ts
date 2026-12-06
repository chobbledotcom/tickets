import { unique } from "#fp";
import type { settlesSession } from "#routes/api/payment-processing/index.ts";
import type { PaymentResult } from "#routes/api/webhook-types.ts";
import { tlaRecords } from "#scripts/verify-models/data.ts";

/** The processed_payments row. `finalized` holds a booking, `failed` holds a
 * final handled outcome such as a refunded placeholder. */
export const ROW_STATES = ["none", "reserved", "finalized", "failed"] as const;
export type RowState = (typeof ROW_STATES)[number];

type Settles = typeof settlesSession;

/** One real delivery of the settled path: the result the production processor
 * answered with, and the row it left behind. */
export type SettledDelivery = {
  readonly result: PaymentResult;
  readonly row: RowState;
};

/** One real rejected-charge delivery: the row it left behind, and whether the
 * order gave way to a receipt. */
export type RejectedDelivery = {
  readonly receipt: boolean;
  readonly row: RowState;
};

/** Whether the order gives way to a receipt after a row. Every delivery that
 * leaves the same row must agree, because the fact names a row and not a
 * delivery. A row no delivery leaves says nothing about a receipt. */
const writesReceiptAfter =
  (settles: Settles) =>
  (row: RowState, left: readonly SettledDelivery[]): boolean => {
    if (left.length === 0) return false;
    const answers = new Set(left.map(({ result }) => settles(result)));
    if (answers.size !== 1) {
      throw new Error(
        `The results that leave a ${row} row disagree on the receipt.`,
      );
    }
    return answers.has(true);
  };

/** The rows after which each writer replaces the order with a receipt. */
export type Receipts = {
  readonly rejected: readonly RowState[];
  readonly settled: readonly RowState[];
};

/** The rows the observed deliveries left, in the order the model names them. */
const receiptRowsAfter = (
  settles: Settles,
  deliveries: readonly SettledDelivery[],
): readonly RowState[] =>
  ROW_STATES.filter((row) =>
    writesReceiptAfter(settles)(
      row,
      deliveries.filter((delivery) => delivery.row === row),
    ),
  );

/** The rows a refunded rejected charge leaves with the order already replaced,
 * in the order the deliveries ran. */
export const rejectedRowsAfter = (
  deliveries: readonly RejectedDelivery[],
): readonly RowState[] =>
  unique(deliveries.filter(({ receipt }) => receipt).map(({ row }) => row));

/** The receipt rows of the settled path, from the deliveries the application
 * ran, beside the rows a refunded rejected charge leaves. */
export const receiptsWith = (
  settles: Settles,
  settled: readonly SettledDelivery[],
  rejected: readonly RejectedDelivery[],
): Receipts => ({
  rejected: rejectedRowsAfter(rejected),
  settled: receiptRowsAfter(settles, settled),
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
