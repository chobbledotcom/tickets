/**
 * The check every writer runs before it moves or removes an attendee's payment
 * rows. The read runs on the caller's OWN write transaction. A refund claim
 * either lands first and stops the writer, or waits for the commit and sees
 * the moved world. Checking any earlier leaves a gap where a claim arrives
 * between the check and the write.
 */

import type { TxScope } from "#db/client.ts";
import {
  type FillableRead,
  primaryPageRows,
  projectPart,
  readPart,
} from "#db/fill-together.ts";
import { primaryBatchPart, readBatchOn } from "#db/read.ts";
import { inQuery, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  typedSql,
} from "#db/sql.ts";
import { reservedUnits } from "#db/stock/reservations.ts";
import { liveBookingOfAttendees } from "#features/subscriptions/db.ts";
import { t } from "#i18n";
import {
  mirroredMoveRefusalOrNull,
  type PaymentWork,
  paymentWorkForMirrors,
  type RowMove,
} from "#payment/admit-move.ts";
import {
  refundAuthorityWorkSql,
  refundLifecycleFor,
  refundMoveRefusalOrNull,
} from "#payment/refund-authority-lifecycle.ts";
import {
  type RefundAuthorityState,
  readRefundAuthorityState,
} from "#payment/refund-authority-state.ts";
import { namedError } from "#shared/named-error.ts";
import { tryResultAsync } from "#shared/result.ts";

interface StoredMoveWork {
  readonly protected_state: string;
  readonly refund_state: string | null;
}

export type PaymentMoveAdmission =
  | { readonly kind: "available" }
  | { readonly kind: "blocked"; readonly reason: string };

export interface PaymentMoveSnapshot {
  readonly admission: Record<RowMove, PaymentMoveAdmission>;
  readonly work: PaymentWork;
}

const workRows = (attendeeIds: readonly number[]) =>
  typedSql<RowsStatement<StoredMoveWork>>(
    sql`SELECT DISTINCT payment.protected_state, charge.refund_state
          FROM processed_payments AS payment
          LEFT JOIN payment_charges AS charge
            ON charge.reference_index = payment.payment_reference_index
         WHERE payment.attendee_id IN (${sqlList(attendeeIds)})`,
  );

/** Pages read the primary. Writers check again inside their transaction. */
const moveReads = (attendeeIds: readonly number[]) => {
  const lines = from(tables.listing_attendees)
    .where({ attendeeId: attendeeIds })
    .values((line) => line.id);
  return [
    workRows(attendeeIds),
    liveBookingOfAttendees(attendeeIds),
    reservedUnits()
      .where((row) => inQuery(row.listingAttendeeId, lines))
      .probe(),
  ] as const;
};

const admissionFor = (reason: string | null): PaymentMoveAdmission =>
  reason === null ? { kind: "available" } : { kind: "blocked", reason };

const paymentFacts = (rows: StoredMoveWork[]) => {
  const mirrors = rows.map((row) => row.protected_state);
  const storedAuthorityStates = new Set(
    rows.flatMap((row) =>
      row.refund_state === null ? [] : [row.refund_state],
    ),
  );
  const authorityStates: RefundAuthorityState[] = [
    ...storedAuthorityStates,
  ].map((state) =>
    readRefundAuthorityState(state, "payment_charges.refund_state"),
  );
  const work = paymentWorkForMirrors(
    mirrors,
    authorityStates.some((state) => !refundLifecycleFor(state).prunable),
  );
  return { authorityStates, mirrors, work };
};

/** A refund needs the payment status but does not move stock or subscriptions. */
export const paymentWorkPart = (attendeeId: number) =>
  projectPart(
    primaryPageRows(workRows([attendeeId])),
    (rows) => paymentFacts(rows).work,
  );

const moveSnapshot = ([rows, subscriptions, reservations]: [
  StoredMoveWork[],
  unknown[],
  unknown[],
]): PaymentMoveSnapshot => {
  const { authorityStates, mirrors, work } = paymentFacts(rows);
  // A merge copies the plan to the kept attendee. A delete loses it.
  const subscriptionRefusal =
    subscriptions.length > 0 ? t("error.subscription_live") : null;
  const stockRefusal =
    reservations.length > 0 ? t("error.stock_reserved") : null;
  const refusalFor = (move: RowMove): string | null =>
    stockRefusal ??
    (move === "delete" ? subscriptionRefusal : null) ??
    mirroredMoveRefusalOrNull(mirrors, move) ??
    refundMoveRefusalOrNull(authorityStates, move);
  return {
    admission: {
      delete: admissionFor(refusalFor("delete")),
      merge: admissionFor(refusalFor("merge")),
    },
    work,
  };
};

/** A payment claim, a provider decision or a refund that the books lack. */
export const hasRefundWork = (attendeeId: number | SqlStatement) =>
  valued<boolean>(sql`EXISTS (
    SELECT 1 FROM processed_payments AS payment
    LEFT JOIN payment_charges AS charge
      ON charge.reference_index = payment.payment_reference_index
    WHERE payment.attendee_id = ${attendeeId}
      AND (payment.protected_state != '' OR ${refundAuthorityWorkSql("charge.")})
  )`);

export const paymentMovePart = (attendeeIds: readonly number[]) =>
  projectPart(primaryBatchPart(moveReads(attendeeIds)), moveSnapshot);

export const loadPaymentMoveSnapshot = (
  attendeeIds: readonly number[],
  prime?: readonly FillableRead[],
) => readPart(paymentMovePart(attendeeIds), prime);

/** Raised when payment rows are in the middle of work the operator has to
 *  settle first. The message is written for whoever asked for the merge or the
 *  delete, so it can be shown as-is. */
export class PaymentRowsBusyError extends namedError("PaymentRowsBusyError") {}

/** Stop the caller's transaction unless every one of these attendees' payment
 *  rows is free to move. Throwing rather than answering means a caller that
 *  forgets to look still fails closed and rolls its transaction back. */
export const assertRowsFreeToMove = async (
  tx: TxScope,
  attendeeIds: readonly number[],
  move: RowMove,
): Promise<void> => {
  const snapshot = moveSnapshot(await readBatchOn(tx, moveReads(attendeeIds)));
  const admission = snapshot.admission[move];
  if (admission.kind === "blocked") {
    throw new PaymentRowsBusyError(admission.reason);
  }
};

/** Run work that can be refused, handing the refusal's words to `refused`
 *  rather than letting them escape. Being turned away is an ordinary answer
 *  for an operator. Anything else thrown is a real fault and is left alone. */
export const orRefusal = async <T>(
  work: () => Promise<T>,
  refused: (message: string) => T,
): Promise<T> => {
  const attempt = await tryResultAsync(work);
  if (attempt.ok) return attempt.value;
  if (attempt.error instanceof PaymentRowsBusyError) {
    return refused(attempt.error.message);
  }
  throw attempt.error;
};
