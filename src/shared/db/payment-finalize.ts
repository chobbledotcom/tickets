import { attendeeOwedSubquery } from "#accounting/projection-sql.ts";

import { abortUnless } from "#db/guarded-writes.ts";
import { preparePaymentReferenceWrite } from "#db/payment-reference-store.ts";
import {
  encryptTicketTokens,
  unresolvedSessionRow,
} from "#db/processed-payments.ts";
import { type Operand, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlSlot, type SqlStatement, sql, sqlLiteral } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { CLAIM_MIRROR } from "#payment/admit-move.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";

/** Abort a batch unless the immediately preceding finalize updated one row.
 * `requiredWhen` lets a conditional operation remain a normal no-op when its
 * business precondition no longer holds. */
const paymentFinalizeGuard = (
  requiredWhen: SqlStatement = sql`1 = 1`,
): SqlStatement =>
  abortUnless(
    sql`processed_payments (payment_session_id, processed_at)`,
    sql`'', NULL`,
  )(sql`changes() = ${1} OR NOT (${requiredWhen})`);

/**
 * SQL predicate: no refund run is holding this attendee's payment rows.
 *
 * A run snapshots the attendee's charges once before refunding. Without this
 * guard, a charge landing mid-run is missed while the run reports success.
 * Reads the plaintext mirror instead of the record because this is a plain SQL
 * guard. A live claim always wins as the row's mirrored state. Kept OUT of
 * `requiredWhen` on purpose. A held attendee must abort the batch for callback
 * retry, not succeed as a no-op.
 */
const noRefundRunHolding = (attendeeId: SqlSlot): SqlStatement =>
  sql`NOT EXISTS (SELECT 1 FROM processed_payments AS holder
     WHERE holder.attendee_id = ${attendeeId}
       AND holder.protected_state = ${sqlLiteral(CLAIM_MIRROR)})`;

/** A condition that always holds. */
const ALWAYS = sql`1 = 1`;

/** What one finalize writes, and the conditions it writes under. */
type FinalizeWrite = {
  attendeeId: Operand<number>;
  guard?: SqlStatement;
  paymentReference: TaggedPaymentReference | null;
  sessionId: string;
  standDownWhen?: SqlStatement;
  ticketTokens: string[];
};

const buildFinalizeStatements = async ({
  attendeeId,
  guard = ALWAYS,
  paymentReference,
  sessionId,
  standDownWhen = ALWAYS,
  ticketTokens,
}: FinalizeWrite): Promise<SqlStatement[]> => {
  const referenceWrite = await preparePaymentReferenceWrite(paymentReference);
  return [
    // Write the blind index in the same statement as its reference so neither
    // exists alone. Refund claims query this index to find duplicate rows
    // holding the same money.
    update(tables.processed_payments, {
      attendeeId,
      paymentReference: referenceWrite.stored?.encrypted ?? "",
      paymentReferenceIndex: referenceWrite.stored?.index ?? "",
      ticketTokens: await encryptTicketTokens(ticketTokens),
    }).where(
      unresolvedSessionRow(
        sessionId,
        valued(guard),
        valued(referenceWrite.claim),
        valued(standDownWhen),
      ),
    ),
    paymentFinalizeGuard(guard),
  ];
};

/** Finalize a newly-created attendee and persist its stable ticket token. The
 * returned guard must stay immediately after the UPDATE in the batch. */
export const batchFinalizeStatements = (
  sessionId: string,
  attendeeId: number | SqlStatement,
  paymentReference: TaggedPaymentReference | null,
  ticketToken: string,
): Promise<SqlStatement[]> =>
  buildFinalizeStatements({
    attendeeId: valued(sql`${attendeeId}`),
    paymentReference,
    sessionId,
    ticketTokens: [ticketToken],
  });

/** Finalize a balance payment only while the attendee still owes the expected
 * amount. Missing and already-resolved sessions abort the whole settle batch. */
export const balanceFinalizeStatements = (
  sessionId: string,
  attendeeId: number,
  expectedAmount: number,
  paymentReference: TaggedPaymentReference,
): Promise<SqlStatement[]> =>
  buildFinalizeStatements({
    attendeeId,
    guard: sql`${attendeeOwedSubquery(String(attendeeId))} = ${expectedAmount}`,
    paymentReference,
    sessionId,
    standDownWhen: noRefundRunHolding(attendeeId),
    ticketTokens: [],
  });
