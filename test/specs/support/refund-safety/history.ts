/** Historical payment shapes used only after a real customer has paid. */

import { assert } from "@std/assert";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import { execute, queryAll } from "#db/client.ts";
import { loadIndexedPaymentReference } from "#db/payment-reference-store.ts";
import { sql } from "#db/sql.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { historicalPaymentReferenceStorage } from "#test-utils/historical-payment-references.ts";
import { withTestSession } from "#test-utils/session.ts";
import type { PaymentProviderType } from "#types";

type StoredReferenceRow = {
  readonly payment_reference: string;
  readonly payment_reference_index: string;
  readonly payment_session_id: string;
  readonly protected_state: string;
  readonly refund_state_name: string | null;
};

type PaymentIdentity = {
  readonly provider: PaymentProviderType;
  readonly reference: string;
};

interface ModernPayment extends PaymentIdentity {
  readonly row: StoredReferenceRow;
}

const paymentRowsFor = (attendeeId: number): Promise<StoredReferenceRow[]> =>
  queryAll<StoredReferenceRow>(
    sql`SELECT payment.payment_session_id, payment.payment_reference,
            payment.payment_reference_index, payment.protected_state,
            charge.refund_state_name
       FROM processed_payments AS payment
       LEFT JOIN payment_charges AS charge
         ON charge.reference_index = payment.payment_reference_index
      WHERE payment.attendee_id = ${attendeeId} AND payment.payment_reference != ''
      ORDER BY processed_at, payment_session_id`,
  );

const oneModernPayment = (attendeeId: number): Promise<ModernPayment> =>
  withTestSession(async () => {
    const attendee = requireValue(
      await getAttendeeOrNull(attendeeId),
      `There is no booking ${attendeeId}`,
    );
    const rows = await paymentRowsFor(attendeeId);
    assert(
      rows.length === 1,
      `Historical setup expected one stored payment for booking ${attendeeId}, found ${rows.length}`,
    );
    const row = firstOf(rows, `No stored payment for booking ${attendeeId}`)[0];
    assert(
      row.protected_state === "",
      `Payment ${row.payment_session_id} already has live refund work`,
    );
    assert(
      row.refund_state_name === null,
      `Payment ${row.payment_session_id} already has live refund work`,
    );
    const { payment } = await loadIndexedPaymentReference(row);
    assert(
      payment.kind === "tagged",
      `Payment ${row.payment_session_id} is already historical`,
    );
    assert(
      attendee.payment_id === payment.reference,
      `Booking ${attendeeId} does not carry payment ${payment.reference}`,
    );
    return { provider: payment.provider, reference: payment.reference, row };
  });

/**
 * Keep the payment on its processed row but remove its provider tag.
 *
 * This represents the later historical shape whose charge was migrated into
 * encrypted reference storage before provider identity was recorded.
 */
export const forgetStoredPaymentProvider = async (
  attendeeId: number,
): Promise<PaymentIdentity> => {
  const { provider, reference, row } = await oneModernPayment(attendeeId);
  const replacement = await historicalPaymentReferenceStorage(reference);
  const result = await execute(
    sql`UPDATE processed_payments
      SET payment_reference = ${replacement.encrypted}, payment_reference_index = ${replacement.index}
    WHERE payment_session_id = ${row.payment_session_id}
      AND payment_reference = ${row.payment_reference}
      AND payment_reference_index = ${row.payment_reference_index}
      AND protected_state = ''
      AND NOT EXISTS (
        SELECT 1
          FROM payment_charges AS charge
         WHERE charge.reference_index = processed_payments.payment_reference_index
      )`,
  );
  assert(
    result.rowsAffected === 1,
    `Payment ${row.payment_session_id} changed while forgetting its provider`,
  );
  return { provider, reference };
};
