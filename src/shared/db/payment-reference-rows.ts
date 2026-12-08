import type { IndexedPaymentReferenceSource } from "#db/payment-reference-store.ts";
import { rowsForIds } from "#db/rows-for-ids.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  sqlLiteral,
  typedSql,
} from "#db/sql.ts";

/** Maximum payment-reference rows one attendee refund can open. */
export const MAX_REFUND_REFERENCES_PER_ATTENDEE = 10;

export type PaymentReferenceRow = IndexedPaymentReferenceSource & {
  attendee_id: number;
  protected_state: string;
  reference_number: number;
  refund_state_name: string | null;
  unindexed_history: number;
};

const selectedPaymentReferenceSql = (idSlots: SqlStatement): SqlStatement =>
  sql`WITH selectedPayment AS (
       SELECT attendee_id, payment_session_id, payment_reference,
              payment_reference_index, protected_state,
              charge.refund_state_name, processed_at
         FROM processed_payments AS payment
         LEFT JOIN payment_charges AS charge
           ON charge.reference_index = payment.payment_reference_index
        WHERE payment.attendee_id IN (${idSlots})
          AND payment.payment_reference != ''
     ), numberedReference AS (
       SELECT attendee_id, payment_session_id, payment_reference,
              payment_reference_index, protected_state, refund_state_name,
              processed_at,
              ROW_NUMBER() OVER (
                PARTITION BY attendee_id
                ORDER BY processed_at, payment_session_id
              ) AS reference_number
         FROM selectedPayment
        WHERE payment_reference_index != ''
     ), referenceRead AS (
       SELECT attendee_id, payment_session_id, payment_reference,
              payment_reference_index, protected_state, refund_state_name,
              processed_at, 0 AS unindexed_history, reference_number
         FROM numberedReference
        WHERE reference_number <= ${sqlLiteral(MAX_REFUND_REFERENCES_PER_ATTENDEE + 1)}
       UNION ALL
       SELECT attendee_id, '', '', '', '', NULL, '', 1, 0
         FROM selectedPayment
        WHERE payment_reference_index = ''
        GROUP BY attendee_id
     )
     SELECT attendee_id, payment_session_id, payment_reference,
            payment_reference_index, protected_state, refund_state_name,
            unindexed_history, reference_number
       FROM referenceRead
      ORDER BY attendee_id, unindexed_history DESC, processed_at,
               payment_session_id`;

/** Typed statement for one or more attendees' selected payment references. */
export const selectedPaymentReferenceRowsStatement = (
  attendeeIds: readonly number[],
): RowsStatement<PaymentReferenceRow> =>
  typedSql<RowsStatement<PaymentReferenceRow>>(
    selectedPaymentReferenceSql(sqlList(attendeeIds)),
  );

/** Load indexed references for only the chosen attendees. One marker row per
 * attendee reports old history without reading its encrypted reference. */
export const loadSelectedPaymentReferenceRows = (
  attendeeIds: readonly number[],
): Promise<PaymentReferenceRow[]> =>
  rowsForIds<PaymentReferenceRow>(attendeeIds, selectedPaymentReferenceSql);
