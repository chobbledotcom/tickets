import { hmacHash } from "#crypto/hashing.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import { insertInto } from "#db/write.ts";
import {
  type RefundReferences,
  refundReferenceSet,
} from "#payment/refund-reference-set.ts";
import { nowIso } from "#shared/now.ts";

export type RefundConfirmationWrite = {
  identity: string;
  kind: "current" | "new";
};

type RefundConfirmationRow = { identity: string };

/** Reserve the one confirmation for an attendee's exact returned charge set.
 * The unique identity turns sequential and concurrent replay into one write. */
export const insertRefundConfirmation = async (
  transaction: TxScope,
  input: RefundReferences,
): Promise<RefundConfirmationWrite> => {
  const { key, referenceIndexes } = refundReferenceSet(input);
  if (referenceIndexes.length === 0 || referenceIndexes.includes("")) {
    throw new Error("A refund confirmation needs indexed payment references");
  }
  const identity = await hmacHash(`refund-confirmation:1:${key}`);
  const [confirmationResult] = await transaction.batch([
    insertInto(
      tables.refund_confirmations,
      { attendeeId: input.attendeeId, created: nowIso(), identity },
      { or: "IGNORE" },
    ).returning("identity"),
    ...referenceIndexes.map((referenceIndex) =>
      insertInto(
        tables.refund_confirmation_references,
        { confirmationIdentity: identity, referenceIndex },
        { or: "IGNORE" },
      ),
    ),
  ]);
  if (confirmationResult === undefined) {
    throw new Error("Refund confirmation write returned no result");
  }
  return {
    identity,
    kind:
      resultRows<RefundConfirmationRow>(confirmationResult).length === 0
        ? "current"
        : "new",
  };
};
