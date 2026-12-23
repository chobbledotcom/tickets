import { expect } from "@std/expect";
import {
  attendeeAccount,
  revenueAccount,
  WORLD,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  type BookingFacts,
  bookingEventGroup,
  mapBooking,
} from "#accounting/mappers.ts";
import { transfersByAccount } from "#accounting/queries.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { postTransfers } from "#accounting/store.ts";
import type { RefundPaymentReference } from "#db/payment-references.ts";
import type { SqlStatement } from "#db/sql.ts";
import type { Transfer, TransferInput } from "#shared/ledger/types.ts";
import { recordAttendeeRefund } from "#shared/refund-ledger/record.ts";
import { requireValue } from "#shared/required-value.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { refundReference } from "#test-utils/payment-state.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";
import { refundLedgerResult } from "#test-utils/refund-ledger.ts";

export const ATTENDEE = 3;
export const BOOKING_AT = "2026-06-21T00:00:00.000Z";

export const facts = (overrides: Partial<BookingFacts> = {}): BookingFacts => ({
  amountPaid: 5000,
  attendeeId: ATTENDEE,
  bookingFee: 0,
  eventId: "sess-1",
  lines: [{ gross: 5000, listingId: 1 }],
  modifiers: [],
  occurredAt: BOOKING_AT,
  ...overrides,
});

export const postBooking = async (
  overrides: Partial<BookingFacts> = {},
): Promise<void> => {
  await postTransfers(await mapBooking(facts(overrides)));
};

export const postProviderPayment = async ({
  amount,
  attendeeId = ATTENDEE,
  eventGroup,
  reference,
}: {
  amount: number;
  attendeeId?: number;
  eventGroup: string;
  reference: string;
}): Promise<void> => {
  await postTransfers([
    {
      amount,
      destination: attendeeAccount(attendeeId),
      eventGroup,
      kind: KIND.payment,
      occurredAt: BOOKING_AT,
      reference,
      source: WORLD,
    },
  ]);
};

/** Pre-claim a booking sale's refund reference under an unrelated account so
 *  posting its refund hits a ledger reference conflict. */
export const blockSaleRefund = async ({
  attendeeId = ATTENDEE,
  eventId,
}: {
  attendeeId?: number;
  eventId?: string;
} = {}): Promise<void> => {
  const targetGroup =
    eventId === undefined ? undefined : await bookingEventGroup(eventId);
  const sale = requireValue(
    (await transfersByAccount(attendeeAccount(attendeeId))).find(
      (leg) =>
        leg.kind === KIND.sale &&
        (targetGroup === undefined || leg.eventGroup === targetGroup),
    ),
    `Missing sale leg to block for attendee ${attendeeId}`,
  );
  await postTransfers([
    {
      amount: 1,
      destination: revenueAccount(99),
      eventGroup: `refund-blocker-${attendeeId}-${eventId ?? "sale"}`,
      kind: KIND.sale,
      occurredAt: BOOKING_AT,
      reference: await legReference([
        "refund",
        sale.eventGroup,
        sale.reference,
      ]),
      source: attendeeAccount(99),
    },
  ]);
};

/** A reference the provider has already returned, on the rows it names. */
export const returnedReference = (
  reference: string,
  sessionIds: readonly [string, ...string[]],
): RefundPaymentReference =>
  refundReference(reference, {
    refundState: "completed",
    rowSessionIds: sessionIds,
    sessionIds,
  });

export const sessionReference = (sessionId: string): RefundPaymentReference =>
  returnedReference(`pi-${sessionId}`, [sessionId]);

export const legacyReference = (reference: string): RefundPaymentReference =>
  refundReference(reference, {
    refundState: "completed",
    rowSessionIds: [`legacy:test:${reference}`],
    sessionIds: [],
  });

export const refundTarget = (
  attendeeId: number,
  sessionId: string,
): { attendeeId: number; references: RefundPaymentReference[] } => ({
  attendeeId,
  references: [sessionReference(sessionId)],
});

export const refundLegsOf = (legs: Transfer[]): Transfer[] =>
  legs.filter((leg) => leg.kind?.startsWith("refund_"));

export const expectNoRefundLegs = async (
  attendeeId = ATTENDEE,
): Promise<void> => {
  expect(
    refundLegsOf(await transfersByAccount(attendeeAccount(attendeeId))),
  ).toEqual([]);
};

export const expectSingleRefundCash = async (
  amount: number,
): Promise<Transfer> => {
  const cash = refundLegsOf(
    await transfersByAccount(attendeeAccount(ATTENDEE)),
  ).filter((leg) => leg.kind === "refund_cash");
  expect(cash.length).toBe(1);
  expect(cash[0]!.amount).toBe(amount);
  return cash[0]!;
};

export const refundCashAmounts = async (
  attendeeId = ATTENDEE,
): Promise<number[]> =>
  refundLegsOf(await transfersByAccount(attendeeAccount(attendeeId)))
    .filter((leg) => leg.kind === "refund_cash")
    .map((leg) => leg.amount)
    .sort((a, b) => a - b);

export const readsTransfers = (sql: string): boolean =>
  sql.includes("FROM transfers");

/** Matches the plain and the `OR IGNORE` insert alike. */
export const writesTransfers = (sql: string): boolean =>
  sql.includes("INTO transfers");

/** Fail the selected statement whether it runs alone or in a batch. */
export const withBrokenLedger = async <T>(
  broken: (sql: string) => boolean,
  message: string,
  work: () => Promise<T>,
): Promise<T> => {
  const check = ({ sql }: SqlStatement) => {
    if (broken(sql)) throw new Error(message);
    return null;
  };
  const restore = wrapDbClient({
    batch: (statements) => {
      for (const statement of statements) check(statement);
    },
    execute: check,
  });
  try {
    return await work();
  } finally {
    restore();
  }
};

export const expectRecordedRefundClearsAttendeeAndRevenue = async (
  attendeeId = ATTENDEE,
  listingId = 1,
  references: readonly RefundPaymentReference[] = [sessionReference("sess-1")],
): Promise<void> => {
  expect(await recordAttendeeRefund(attendeeId, references)).toEqual(
    refundLedgerResult(references),
  );
  expect(await accountBalance(attendeeAccount(attendeeId))).toBe(0);
  expect(await accountBalance(revenueAccount(listingId))).toBe(0);
};

/** Two identical amounts can belong to different sales. Match each stored
 * reference once, then check its direction, physical group and amount. */
export const expectExactRefund = async (
  originals: readonly Transfer[],
  refunds: readonly TransferInput[],
) => {
  expect(refunds).toHaveLength(originals.length);
  const byReference = new Map(refunds.map((leg) => [leg.reference, leg]));
  for (const leg of originals) {
    const reference = await legReference([
      "refund",
      leg.eventGroup,
      leg.reference,
    ]);
    expect(byReference.get(reference)).toMatchObject({
      amount: leg.amount,
      destination: leg.source,
      eventGroup: await eventGroup(["refund", leg.eventGroup]),
      kind: leg.kind === "payment" ? "refund_cash" : `refund_${leg.kind}`,
      reversesGroup: leg.eventGroup,
      source: leg.destination,
    });
  }
};
