// effects: pure
import { TransactionValidationError } from "#db/transaction-error.ts";
import type { Refused, WriteVerdict } from "#shared/rest/record-contract.ts";

export const transactionValidationMessageOrRethrow = (
  error: unknown,
): string => {
  if (error instanceof TransactionValidationError) {
    return error.message;
  }
  throw error;
};

/** Run one write step and turn a TransactionValidationError into a refusal. */
export const catchValidationRefusal = async <Answer>(
  step: () => Promise<Answer>,
): Promise<Refused | Answer> => {
  try {
    return await step();
  } catch (error) {
    return {
      kind: "refused",
      message: transactionValidationMessageOrRethrow(error),
    };
  }
};

/** One create's answer: the row, or the text that refused it. */
export type CreateResult<Row> =
  | { ok: true; row: Row }
  | { ok: false; error: string };

/** Turn one create verdict into its answer. `missing` is the text for a row
 *  that is not there. */
export const createResultOf = <Row>(
  verdict: WriteVerdict<Row>,
  missing: string,
): CreateResult<Row> =>
  verdict.kind === "written"
    ? { ok: true, row: verdict.row }
    : {
        error: verdict.kind === "refused" ? verdict.message : missing,
        ok: false,
      };
