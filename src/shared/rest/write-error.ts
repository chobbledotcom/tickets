// effects: pure
import {
  TransactionConflictError,
  TransactionValidationError,
} from "#db/transaction-error.ts";
import type { Refused } from "#shared/rest/record-contract.ts";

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
      ...(error instanceof TransactionConflictError ? { status: 409 } : {}),
    };
  }
};
