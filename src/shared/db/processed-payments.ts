/**
 * Processed payments table operations (idempotency for webhook handling)
 *
 * Uses a two-phase locking pattern to prevent duplicate attendee creation:
 * 1. reserveSession() - Claims the session with NULL attendee_id
 * 2. createBookingAtomic() with batchFinalizeStatements() inside the same batch
 *    - Creates the attendee and sets attendee_id atomically, closing the crash
 *    window between creation and a separate finalize call.
 *
 * reserveSession() claims missing and stale unresolved rows with one conditional
 * upsert. A lookup in the same batch returns any existing outcome.
 */

import { decrypt, encrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import {
  execute,
  executeBatchWithResults,
  queryOnePrimary,
  resultRows,
  withTransaction,
} from "#db/client.ts";
import { paymentRowStateValues } from "#db/payment-claim.ts";
import {
  storePaymentReference,
  unclaimedPaymentReference,
} from "#db/payment-reference-store.ts";
import {
  and,
  type Condition,
  equal,
  lessThan,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { deleteFrom, insertInto, update } from "#db/write.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import {
  EMPTY_ROW_STATE,
  readRowState,
  type StoredPaymentFailure,
  writeRowState,
} from "#payment/row-state.ts";
import { hasLiveRowWork, withOutcome } from "#payment/row-transitions.ts";
import { STALE_RESERVATION_MS } from "#shared/limits.ts";
import { isoBefore, nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";

export { STALE_RESERVATION_MS };

/**
 * A processed_payments row is in exactly one of three lifecycle states, encoded
 * across two columns: **reserved** (in-progress: attendee_id NULL, no
 * failure_data), **finalized** (success: attendee_id set), **failed** (terminal
 * handled failure: attendee_id NULL, failure_data set). This predicate is the
 * single source of truth for the unresolved shape, so the encoding can't drift
 * between call sites.
 */
export const UNRESOLVED_RESERVATION = sql`attendee_id IS NULL AND failure_data = ''`;

/** {@link UNRESOLVED_RESERVATION} as a condition of a write. */
const unresolved = valued<boolean>(UNRESOLVED_RESERVATION);

/** The condition that keeps the row of this session while its reservation is
 *  unresolved and each of `more` holds. */
export const unresolvedSessionRow =
  (sessionId: string, ...more: Condition[]) =>
  (payment: Node<"processed_payments">): Condition[] => [
    equal(payment.paymentSessionId, sessionId),
    unresolved,
    ...more,
  ];

/** Processed payment record */
export type ProcessedPayment = {
  paymentSessionId: string;
  attendeeId: number | null;
  processedAt: string;
  /** Encrypted "+"-joined ticket tokens; "" while none are stored. */
  ticketTokens: EnvKeyEncrypted | "";
  /** Encrypted payment-row state carrying an outcome once a session reaches a
   * handled terminal failure (refund issued, sold out, price changed, …); ""
   * while a row is in-progress or finalized. The message can embed an
   * encrypted-at-rest listing name, so the whole state is encrypted too. */
  failureData: EnvKeyEncrypted | "";
  /** Provider-specific refundable payment reference (e.g. Stripe pi_...). */
  paymentReference: OwnerKeyEncrypted | "";
};

const FAILURE_DATA_CONTEXT = "processed_payments.failure_data";

/** Result of session reservation attempt */
export type ReserveSessionResult =
  | { reserved: true }
  | { reserved: false; existing: ProcessedPayment };

/** A void write parameterized by a single payment session ID: takes the
 * statement for one session and returns a function that runs it. */
const sessionIdWrite =
  (statementFor: (sessionId: string) => SqlStatement) =>
  async (sessionId: string): Promise<void> => {
    await execute(statementFor(sessionId));
  };

/**
 * Release an in-progress reservation so the very next delivery can re-claim it.
 * Deletes only a still-unresolved row, so it never clobbers a finalized success
 * or a recorded terminal failure that a racing delivery may have written.
 *
 * The webhook releases a *fresh* reservation whose refund of a real payment
 * just failed: recording no outcome but holding the lock would make the next
 * redelivery collide and return 409 until the row goes stale (~5 min), gating
 * refund recovery on a local timer instead of provider redelivery.
 */
export const releaseReservation = sessionIdWrite((sessionId) =>
  deleteFrom(tables.processed_payments).where(unresolvedSessionRow(sessionId)),
);

/**
 * Delete all stale reservations (unfinalized, outcome-less, and older than
 * STALE_RESERVATION_MS). Called from admin listing views to clean up abandoned
 * checkouts. Rows carrying a recorded terminal failure are kept so a late
 * redirect/webhook replays the handled outcome rather than re-refunding.
 */
export const deleteAllStaleReservations = async (): Promise<number> => {
  const cutoff = isoBefore(STALE_RESERVATION_MS);
  const result = await execute(
    deleteFrom(tables.processed_payments).where((payment) => [
      unresolved,
      lessThan(payment.processedAt, cutoff),
    ]),
  );
  return result.rowsAffected;
};

const paymentSessionRead = (sessionId: string) =>
  from(tables.processed_payments)
    .where({ paymentSessionId: sessionId })
    .pick(
      "paymentSessionId",
      "attendeeId",
      "processedAt",
      "ticketTokens",
      "failureData",
      "paymentReference",
    );

/** A receipt can read the payment row but cannot reserve it. */
export const readSessionPaymentOrNull = (
  sessionId: string,
): Promise<ProcessedPayment | null> =>
  queryOnePrimary<ProcessedPayment>(paymentSessionRead(sessionId));

/**
 * Reserve a payment session for processing (first phase of two-phase lock).
 * Missing and stale unresolved rows are claimed atomically. Existing fresh,
 * finalized, and failed rows are returned without changing them.
 */
export const reserveSession = async (
  sessionId: string,
): Promise<ReserveSessionResult> => {
  const claimedAt = nowIso();
  const staleBefore = isoBefore(STALE_RESERVATION_MS);
  // The blank pair comes from the row-state builder, so a reclaimed row is
  // reset to exactly the state every other writer calls empty.
  const blank = await paymentRowStateValues(EMPTY_ROW_STATE);
  const [claimResult, lookupResult] = await executeBatchWithResults([
    insertInto(
      tables.processed_payments,
      {
        attendeeId: null,
        paymentSessionId: sessionId,
        processedAt: claimedAt,
      },
      {
        onConflict: {
          on: ["paymentSessionId"],
          set: () => ({
            attendeeId: null,
            failureData: blank.failureData,
            paymentReference: "",
            paymentReferenceIndex: "",
            protectedState: blank.protectedState,
            ticketTokens: "",
          }),
          take: ["processedAt"],
          where: (row) =>
            and(unresolved, lessThan(row.processedAt, staleBefore)),
        },
      },
    ).returning("paymentSessionId"),
    paymentSessionRead(sessionId),
  ]);
  if (resultRows(claimResult!)[0] !== undefined) return { reserved: true };
  const existing = resultRows<ProcessedPayment>(lookupResult!)[0];
  if (!existing) {
    throw new Error(`Reserved payment session is missing: ${sessionId}`);
  }
  return { existing, reserved: false };
};

/** Encrypt ticket tokens for the atomic payment finalize. */
export const encryptTicketTokens = (
  ticketTokens: string[],
): Promise<EnvKeyEncrypted> => encrypt(ticketTokens.join("+"));

/**
 * Heals a reservation ONLY while it is unresolved, so it never overwrites the
 * `attendee_id` or blanks the `ticket_tokens` a racing delivery just finalized.
 * The guard is {@link UNRESOLVED_RESERVATION}, so the first outcome wins.
 *
 * A replayed `paymentReference` is stored too. After a prune, that is the only
 * refundable id a provider-less or admin-added attendee's balance charge has.
 */
export const finalizeSessionIfUnresolved = async (
  sessionId: string,
  attendeeId: number,
  paymentReference: TaggedPaymentReference | null,
): Promise<void> => {
  if (paymentReference === null) {
    await execute(
      update(tables.processed_payments, { attendeeId }).where(
        unresolvedSessionRow(sessionId),
      ),
    );
    return;
  }
  // The index goes in with the reference it indexes, never separately: a
  // refund claim finds another row holding the same money by that column, so a
  // reference stored without one is money no claim can see.
  const referenceClaim = await unclaimedPaymentReference(paymentReference);
  const storedReference = await storePaymentReference(paymentReference);
  await withTransaction(async (tx) => {
    const finalized = await tx.execute(
      update(tables.processed_payments, {
        attendeeId,
        paymentReference: storedReference.encrypted,
        paymentReferenceIndex: storedReference.index,
      }).where(unresolvedSessionRow(sessionId, valued(referenceClaim))),
    );
    if (finalized.rowsAffected > 0) return;
    const blocked = await tx.execute(
      sql`SELECT 1
              FROM processed_payments AS payment
             WHERE payment.payment_session_id = ${sessionId}
               AND ${UNRESOLVED_RESERVATION}
               AND NOT (${referenceClaim})`,
    );
    if (resultRows(blocked).length > 0) {
      throw new Error("Payment cannot finalize while its reference is held");
    }
  });
};

const storedSessionFailure = (failure: StoredPaymentFailure): string =>
  // The SQL fence already guarantees the slot is empty; the pure guard makes
  // the same law hold for every future caller.
  writeRowState(withOutcome(EMPTY_ROW_STATE, failure), FAILURE_DATA_CONTEXT);

/**
 * One terminal-failure transition that can join an existing transaction.
 * `statement` establishes the conservative outcome; once follow-up money work
 * finishes, {@link advanceSessionFailure} moves it to its final shape.
 */
export interface PreparedSessionFailure {
  readonly statement: SqlStatement;
}

export const prepareSessionFailure = async (
  sessionId: string,
  failure: StoredPaymentFailure,
): Promise<PreparedSessionFailure> => ({
  statement: update(tables.processed_payments, {
    failureData: await encrypt(storedSessionFailure(failure)),
  }).where(unresolvedSessionRow(sessionId)),
});

/** The stored outcome bytes a session row currently holds, read from the
 * primary so an advance never fences against a lagging replica's copy. */
const readStoredOutcome = async (
  sessionId: string,
): Promise<EnvKeyEncrypted | "" | null> => {
  const row = await queryOnePrimary<{ failure_data: EnvKeyEncrypted | "" }>(
    sql`SELECT failure_data FROM processed_payments WHERE payment_session_id = ${sessionId} AND attendee_id IS NULL`,
  );
  return row === null ? null : row.failure_data;
};

const unexpectedOutcomeMove = (sessionId: string): Error =>
  new Error(`Payment session outcome advanced unexpectedly: ${sessionId}`);

/** The current outcome's canonical form, for comparing against a move's
 * endpoints. A resolved row whose slot will not parse is corruption. */
const canonicalStoredOutcome = async (
  sessionId: string,
  stored: EnvKeyEncrypted,
): Promise<string> =>
  storedSessionFailure(
    requireValue(
      await parseSessionFailure(stored),
      `Payment session outcome is missing: ${sessionId}`,
    ),
  );

/**
 * One fenced attempt to move a session's stored outcome to `to`: the write
 * lands only while the row still holds the exact `fence` bytes. When the
 * fence misses, the row must have converged to `to` (a racing advance won) or
 * vanished (pruned) — anything else is a real conflict and throws. Exported
 * for that race arm: a test can hand it a stale fence deterministically,
 * where a live race cannot be scripted.
 */
export const advanceStoredOutcomeOnce = async (
  sessionId: string,
  fence: EnvKeyEncrypted,
  to: StoredPaymentFailure,
): Promise<void> => {
  const toState = storedSessionFailure(to);
  const changed = await execute(
    update(tables.processed_payments, {
      failureData: await encrypt(toState),
    }).where({
      attendeeId: null,
      failureData: fence,
      paymentSessionId: sessionId,
    }),
  );
  if (changed.rowsAffected === 1) return;
  const after = await readStoredOutcome(sessionId);
  if (after === null || after === "") return;
  if ((await canonicalStoredOutcome(sessionId, after)) !== toState) {
    throw unexpectedOutcomeMove(sessionId);
  }
};

/**
 * Advance a stored terminal outcome from its conservative shape to its final
 * one, once the follow-up money work has finished. Reads the row fresh, so
 * ANY later process — not just the one that stored it — can finish the move.
 * The write is fenced on the exact bytes just read; a racing advance makes
 * this one converge instead of clobbering. A missing or re-reserved row means
 * the idempotency record was pruned mid-move: the durable money records are
 * already correct, so there is nothing left to advance.
 */
export const advanceSessionFailure = async (
  sessionId: string,
  from: StoredPaymentFailure,
  to: StoredPaymentFailure,
): Promise<void> => {
  const fromState = storedSessionFailure(from);
  if (fromState === storedSessionFailure(to)) return;
  const stored = await readStoredOutcome(sessionId);
  if (stored === null || stored === "") return;
  const current = await canonicalStoredOutcome(sessionId, stored);
  if (current === storedSessionFailure(to)) return;
  if (current !== fromState) throw unexpectedOutcomeMove(sessionId);
  await advanceStoredOutcomeOnce(sessionId, stored, to);
};

/**
 * Record a handled terminal failure on a still-unresolved session. A later
 * redirect/webhook for the same session reads this back via
 * {@link parseSessionFailure} and returns the same outcome, so refunds and
 * validation never run twice. Guarded on {@link UNRESOLVED_RESERVATION}, so it
 * never clobbers a finalized success and never overwrites an already-recorded
 * failure (the first outcome wins); a no-op if the row was pruned away.
 */
export const markSessionFailed = async (
  sessionId: string,
  failure: StoredPaymentFailure,
): Promise<void> => {
  const prepared = await prepareSessionFailure(sessionId, failure);
  await execute(prepared.statement);
};

/**
 * Parse a stored terminal failure, or null when the row carries none. A
 * non-empty value is an app-written durable outcome, so decryption or schema
 * failure is corruption and must surface here instead of being mistaken for a
 * handled booking result.
 */
export const parseSessionFailure = async (
  failureData: EnvKeyEncrypted | "",
): Promise<StoredPaymentFailure | null> => {
  if (!failureData) return null;
  const state = readRowState(await decrypt(failureData), FAILURE_DATA_CONTEXT);
  if (state.outcome === undefined || hasLiveRowWork(state)) {
    throw new Error(`${FAILURE_DATA_CONTEXT}: invalid terminal session state`);
  }
  return state.outcome;
};

/** What a payment row holds. A booked row's slot can carry the owner's refund
 * work, so only a row with no booking holds a final outcome. */
export type RowHolding =
  | { readonly kind: "booked"; readonly attendeeId: number }
  | { readonly kind: "handled"; readonly failure: StoredPaymentFailure }
  | { readonly kind: "none" };

export const rowHolding = async ({
  attendeeId,
  failureData,
}: Pick<
  ProcessedPayment,
  "attendeeId" | "failureData"
>): Promise<RowHolding> => {
  if (attendeeId !== null) return { attendeeId, kind: "booked" };
  const failure = await parseSessionFailure(failureData);
  return failure === null ? { kind: "none" } : { failure, kind: "handled" };
};

/**
 * Decrypt the ticket_tokens field from a processed payment record.
 * Returns the plaintext token string (e.g. "tok1+tok2") or empty string.
 */
export const decryptSessionTokens = async (
  encryptedTokens: EnvKeyEncrypted | "",
): Promise<string> => {
  if (!encryptedTokens) return "";
  return await decrypt(encryptedTokens);
};

/**
 * Clear stored ticket tokens for a session (after redirect has consumed them)
 */
export const clearSessionTokens = sessionIdWrite((sessionId) =>
  update(tables.processed_payments, { ticketTokens: "" }).where({
    paymentSessionId: sessionId,
  }),
);
