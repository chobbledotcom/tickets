// effects: pure
import { sortStrings } from "#fp";

export type RefundReferences = {
  attendeeId: number;
  referenceIndexes: readonly string[];
};

/** Stored confirmations and recovery notes depend on this order and key format. */
export const refundReferenceSet = (refund: RefundReferences) => {
  const referenceIndexes = sortStrings([...new Set(refund.referenceIndexes)]);
  return {
    key: JSON.stringify([refund.attendeeId, referenceIndexes]),
    referenceIndexes,
  };
};
