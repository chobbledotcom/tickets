/** What each attendee paid: the money that reached their account from the
 * outside world, less the money that a refund sent back. A checkout, a
 * renewal, a settled balance and a payment that the owner recorded all arrive
 * this way. */

import { ATTENDEE } from "#accounting/accounts.ts";
import { accountMeasuresPart } from "#accounting/measure-reads.ts";
import {
  type AccountId,
  countOf,
  externalCashOf,
  largestOf,
  oneAccount,
  paidIn,
} from "#accounting/projection-sql.ts";
import { attendeesWithIds } from "#db/attendees/reads.ts";
import type { ValuesStatement } from "#db/select/expression.ts";
import { epochMsToIso } from "#shared/validation/timestamp.ts";

/** How many payments reached one attendee, the total less refunds, and the
 * time of the newest payment. An attendee with no payment has a count of zero
 * and no time. */
export type PaymentSummary = {
  count: number;
  lastPaidAt: string | null;
  total: number;
};

const paymentMeasures = (id: AccountId) => {
  const attendee = oneAccount(ATTENDEE, id);
  return {
    count: countOf(paidIn(attendee)),
    lastPaidAt: largestOf(paidIn(attendee), (leg) => leg.occurredAt),
    total: externalCashOf(attendee),
  };
};

/** One payment summary for each selected attendee. */
export const paymentSummariesPart = (attendeeIds: ValuesStatement<number>) =>
  accountMeasuresPart(
    attendeesWithIds(attendeeIds).values((attendee) => attendee.id),
    paymentMeasures,
    ({ count, lastPaidAt, total }): PaymentSummary => ({
      count,
      lastPaidAt: lastPaidAt === null ? null : epochMsToIso(lastPaidAt),
      total,
    }),
  );
