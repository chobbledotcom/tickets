/**
 * Where a paid session stands, from its payment row, its ledger legs and its
 * receipt. A session whose order cannot be read, or whose order is a receipt,
 * is answered from here. The answer table in missing-order.ts keys on this
 * union, so a new standing is a compile error until every surface says what
 * it answers.
 */

import { bookingEventGroup } from "#accounting/mappers.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { balanceEventGroup } from "#db/attendees/balance.ts";
import { queryOnePrimary } from "#db/client.ts";
import {
  type RowHolding,
  rowHolding,
  STALE_RESERVATION_MS,
} from "#db/processed-payments.ts";
import { sql, sqlList } from "#db/sql.ts";
import type { StoredPaymentFailure } from "#payment/row-state.ts";
import { isoBefore } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";

/**
 * - booked: the payment row holds the booking.
 * - handled: the payment row holds a final outcome, such as a refund.
 * - recorded: the payment row is gone. The ledger holds the money or a
 *   receipt was kept, so the outcome is known only to be final.
 * - reserved: another delivery still holds the session.
 * - open: none of these. The order is lost.
 */
export type SessionStanding =
  | { kind: "booked" }
  | { kind: "handled"; failure: StoredPaymentFailure }
  | { kind: "recorded" }
  | { kind: "reserved" }
  | { kind: "open" };

/** What the payment row holds, whether a delivery still holds the session,
 * and whether a ledger leg or a kept receipt shows the settle. */
type StandingFacts = {
  readonly row: RowHolding;
  readonly claimed: boolean;
  readonly recorded: boolean;
};

/** Where a session stands, from what its payment row and its ledger hold. A
 * booking outranks a final outcome, and the payment row outranks the ledger. */
export const standingOf = ({
  claimed,
  recorded,
  row,
}: StandingFacts): SessionStanding => {
  if (row.kind === "booked") return { kind: "booked" };
  if (row.kind === "handled") return { failure: row.failure, kind: "handled" };
  if (recorded) return { kind: "recorded" };
  return claimed ? { kind: "reserved" } : { kind: "open" };
};

const RECEIPT_REPLAYS = {
  booked: true,
  handled: true,
  open: false,
  recorded: false,
  reserved: false,
} satisfies Record<SessionStanding["kind"], boolean>;

/** Only a stored outcome needs the receipt details. A ledger-only replay
 * gives the same answer whether or not the receipt is still present. */
export const receiptServes = (standing: SessionStanding): boolean =>
  RECEIPT_REPLAYS[standing.kind];

/** Read where a session stands, from its payment row and its ledger groups.
 * The ledger and the receipt outlive the payment row, so a late replay still
 * reads as settled. The read uses the primary, because the answer decides money and a
 * lagging replica can miss a settle that just landed. */
export const sessionStanding = async (
  sessionId: string,
  receipt: boolean,
): Promise<SessionStanding> => {
  const eventGroups = await Promise.all([
    bookingEventGroup(sessionId),
    balanceEventGroup(sessionId),
  ]);
  const read = await queryOnePrimary<{
    attendee_id: number | null;
    claimed: number;
    failure_data: EnvKeyEncrypted | "" | null;
    recorded: number;
  }>(
    sql`SELECT
        (SELECT payment.attendee_id FROM processed_payments AS payment
          WHERE payment.payment_session_id = ${sessionId}) AS attendee_id,
        (SELECT payment.failure_data FROM processed_payments AS payment
          WHERE payment.payment_session_id = ${sessionId}) AS failure_data,
        EXISTS(SELECT 1 FROM processed_payments AS payment
                WHERE payment.payment_session_id = ${sessionId}
                  AND payment.processed_at >= ${isoBefore(STALE_RESERVATION_MS)}) AS claimed,
        EXISTS(SELECT 1 FROM transfers AS transfer
                WHERE transfer.event_group IN (${sqlList(eventGroups)})) AS recorded`,
  );
  const row = requireValue(read, "A session-standing read gives one row");
  return standingOf({
    claimed: row.claimed === 1,
    recorded: receipt || row.recorded === 1,
    // A session with no payment row reads as a row that holds nothing.
    row: await rowHolding({
      attendeeId: row.attendee_id,
      failureData: row.failure_data ?? "",
    }),
  });
};
