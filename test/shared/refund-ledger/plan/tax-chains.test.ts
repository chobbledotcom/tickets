import { assertRejects } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  attendeeAccount,
  revenueAccount,
  TAX_VAT,
  WORLD,
} from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { bookingEventGroup, mapRefund } from "#accounting/mappers.ts";
import {
  bookingSaleTotalSubquery,
  externalCashBalanceSubquery,
  orderTotalSubquery,
  reservationSubtotalSubquery,
} from "#accounting/projection-sql.ts";
import { ledgerTotalsPart, transfersByAccount } from "#accounting/queries.ts";
import { emptyRange } from "#accounting/range.ts";
import { postTransferGroups, postTransfers } from "#accounting/store.ts";
import { balanceEventGroup } from "#db/attendees/balance.ts";
import { refundedForBooking } from "#db/attendees/select.ts";
import { execute, queryAll, queryOne } from "#db/client.ts";
import { literal } from "#db/select/expression.ts";
import { updateTaxPolicy } from "#db/settings/tax.ts";
import { sql } from "#db/sql.ts";
import { computeAttendeeRefund } from "#shared/refund-ledger/plan.ts";
import { recordAttendeeRefund } from "#shared/refund-ledger/record.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import { NO_TAX, type TaxPolicy } from "#shared/tax/types.ts";
import {
  ATTENDEE,
  BOOKING_AT,
  postBooking,
  sessionReference,
} from "#test/shared/refund-ledger/helpers.ts";
import { expectExactRefund } from "#test/shared/refund-ledger/inverses.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createBooking } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { refundLedgerResult } from "#test-utils/refund-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";

const basis = { lines: [{ gross: 1000, listingId: 1 }], modifiers: [] };

/** Every assessment row is still open: a batch that failed must leave the
 *  chain exactly as it found it. */
const expectAllAssessmentsActive = async () => {
  const states = await queryAll<{ state: string }>(
    sql`SELECT state FROM booking_tax_assessments`,
  );
  expect(states.every(({ state }) => state === "active")).toBe(true);
};

/** No refund leg of any kind has been written for the attendee. */
const expectNoRefundLegs = async () => {
  expect(
    (await transfersByAccount(attendeeAccount(ATTENDEE))).some((leg) =>
      leg.kind?.startsWith("refund_"),
    ),
  ).toBe(false);
};

const assessment = async (
  revision: number,
  eventGroup: string,
  policy: TaxPolicy,
) => {
  await execute(
    sql`INSERT INTO booking_tax_assessments (booking_group, revision, attendee_id, event_group, state, assessment, occurred_at) VALUES (${await bookingEventGroup("tax-chain")}, ${revision}, ${ATTENDEE}, ${eventGroup}, 'active', ${JSON.stringify(assessTax(basis, policy))}, ${BOOKING_AT})`,
  );
};

const postChain = async (unsettled = false) => {
  await postBooking({
    amountPaid: 1000,
    eventId: "tax-chain",
    lines: basis.lines,
  });
  await assessment(0, await bookingEventGroup("tax-chain"), NO_TAX);
  await postTransfers([
    {
      amount: 167,
      destination: attendeeAccount(ATTENDEE),
      eventGroup: "tax-correction-1",
      kind: KIND.taxSale,
      occurredAt: BOOKING_AT,
      reference: "tax-sale-1",
      source: revenueAccount(1),
    },
    {
      amount: 167,
      destination: TAX_VAT,
      eventGroup: "tax-correction-1",
      kind: KIND.vat,
      occurredAt: BOOKING_AT,
      reference: "tax-vat-1",
      source: attendeeAccount(ATTENDEE),
    },
  ]);
  await assessment(1, "tax-correction-1", {
    mode: "calculate_from_total",
    rateBasisPoints: 2000,
  });
  await postTransfers([
    {
      amount: unsettled ? 167 : 76,
      destination: revenueAccount(1),
      eventGroup: "tax-correction-2",
      kind: KIND.taxSale,
      occurredAt: BOOKING_AT,
      reference: "tax-sale-2",
      source: attendeeAccount(ATTENDEE),
    },
    {
      amount: unsettled ? 67 : 76,
      destination: attendeeAccount(ATTENDEE),
      eventGroup: "tax-correction-2",
      kind: KIND.vat,
      occurredAt: BOOKING_AT,
      reference: "tax-vat-2",
      source: TAX_VAT,
    },
  ]);
  await assessment(2, "tax-correction-2", {
    mode: unsettled ? "add_to_total" : "calculate_from_total",
    rateBasisPoints: 1000,
  });
};

const expectChainCleared = async () => {
  expect(await accountBalance(attendeeAccount(ATTENDEE))).toBe(0);
  expect(await accountBalance(revenueAccount(1))).toBe(0);
  expect(await accountBalance(TAX_VAT)).toBe(0);
  const states = await queryAll<{ state: string }>(
    sql`SELECT state FROM booking_tax_assessments ORDER BY revision DESC LIMIT 1`,
  );
  expect(states[0]!.state).toBe("refunded");
};

const bookingRefunded = async () => {
  const group = await bookingEventGroup("tax-chain");
  return (await queryOne<{ value: number }>(
    sql`SELECT ${refundedForBooking({
      attendeeId: literal(ATTENDEE),
      eventGroup: literal(group),
      listingId: literal(1),
      placeholderWhen: false,
    })} AS value`,
  ))!.value;
};

describeWithEnv("refund ledger > tax assessment chains", { db: true }, () => {
  setupErrorSpy();
  it("reverses every physical correction exactly, closes the assessment, and replays without more rows", async () => {
    await postChain();
    const assessedLegs = await transfersByAccount(attendeeAccount(ATTENDEE));
    const history = () =>
      queryAll<{ revision: number; state: string; assessment: string }>(
        sql`SELECT revision, state, assessment FROM booking_tax_assessments
            WHERE attendee_id = ${ATTENDEE} ORDER BY revision`,
      );
    const previous = await history();
    expect(previous.map((row) => row.revision)).toEqual([0, 1, 2]);
    await updateTaxPolicy({ mode: "add_to_total", rateBasisPoints: 10000 });
    expect(await history()).toEqual(previous);
    expect(await transfersByAccount(attendeeAccount(ATTENDEE))).toEqual(
      assessedLegs,
    );
    const reference = sessionReference("tax-chain");
    const request = { attendeeId: ATTENDEE, references: [reference] };
    const plan = await computeAttendeeRefund(request);
    expect(plan.groups).toHaveLength(3);
    expect(plan.result).toEqual(refundLedgerResult([reference]));
    await expectExactRefund(assessedLegs, plan.groups.flat());
    expect(await recordAttendeeRefund(ATTENDEE, [reference])).toEqual(
      refundLedgerResult([reference]),
    );
    await expectChainCleared();
    const closed = [
      ...previous,
      { ...previous[2]!, revision: 3, state: "refunded" },
    ];
    expect(await history()).toEqual(closed);
    const before = await transfersByAccount(attendeeAccount(ATTENDEE));
    const added = before.filter((leg) => leg.reversesGroup !== undefined);
    await expectExactRefund(assessedLegs, added);
    expect(before).toHaveLength(assessedLegs.length * 2);
    expect(added.filter((leg) => leg.kind === KIND.refundTaxSale)).toHaveLength(
      2,
    );
    const replay = await computeAttendeeRefund(request);
    expect(replay.groups).toEqual([]);
    expect(replay.statements).toEqual([]);
    expect(replay.result).toEqual(refundLedgerResult([reference]));
    expect(await recordAttendeeRefund(ATTENDEE, [reference])).toEqual(
      refundLedgerResult([reference]),
    );
    expect(await transfersByAccount(attendeeAccount(ATTENDEE))).toEqual(before);
    expect(await history()).toEqual(closed);
  });

  it("repairs an original-only reversal instead of reporting the tax chain recorded", async () => {
    await postChain();
    const original = (
      await transfersByAccount(attendeeAccount(ATTENDEE))
    ).filter(
      (leg) =>
        leg.eventGroup !== "tax-correction-1" &&
        leg.eventGroup !== "tax-correction-2",
    );
    await postTransfers(
      await mapRefund({ occurredAt: BOOKING_AT, orderLegs: original }),
    );
    expect(await bookingRefunded()).toBe(0);
    const reference = sessionReference("tax-chain");
    expect(await recordAttendeeRefund(ATTENDEE, [reference])).toEqual(
      refundLedgerResult([reference]),
    );
    await expectChainCleared();
    expect(await bookingRefunded()).toBe(1);
  });

  it("keeps an unpaid added-tax chain for review when another reference is still with the provider", async () => {
    await postChain(true);
    await postBooking({
      amountPaid: 1000,
      eventId: "other-booking",
      lines: [{ gross: 1000, listingId: 2 }],
    });
    const reference = sessionReference("tax-chain");
    expect(await recordAttendeeRefund(ATTENDEE, [reference])).toEqual(
      refundLedgerResult([], [reference], [reference]),
    );
    await expectNoRefundLegs();
    expect(await accountBalance(TAX_VAT)).toBe(100);
  });

  it("keeps balance-payment attribution until both references return", async () => {
    await postChain(true);
    await postTransfers([
      {
        amount: 100,
        destination: attendeeAccount(ATTENDEE),
        eventGroup: await balanceEventGroup("tax-balance"),
        kind: KIND.payment,
        occurredAt: BOOKING_AT,
        reference: "tax-balance-payment",
        source: WORLD,
      },
    ]);
    const booking = sessionReference("tax-chain");
    const balance = sessionReference("tax-balance");
    expect(await recordAttendeeRefund(ATTENDEE, [booking])).toEqual(
      refundLedgerResult([], [booking], [booking]),
    );
    expect(await recordAttendeeRefund(ATTENDEE, [booking, balance])).toEqual(
      refundLedgerResult([booking, balance]),
    );
    await expectChainCleared();
    const cash = (await transfersByAccount(attendeeAccount(ATTENDEE))).filter(
      (leg) => leg.kind === KIND.refundCash,
    );
    expect(cash.map(({ amount }) => amount).sort((a, b) => a - b)).toEqual([
      100, 1000,
    ]);
  });

  it("rejects a stale refund before writing any chain reversal", async () => {
    await postChain();
    const computed = await computeAttendeeRefund({
      attendeeId: ATTENDEE,
      references: [sessionReference("tax-chain")],
    });
    await assessment(3, "another-correction", NO_TAX);
    await assertRejects(() =>
      postTransferGroups(computed.groups, computed.statements),
    );
    await expectNoRefundLegs();
    expect(await accountBalance(TAX_VAT)).toBe(91);
  });

  it("fences the first assessment added to a legacy booking during refund preparation", async () => {
    await postBooking({
      amountPaid: 1000,
      eventId: "tax-chain",
      lines: basis.lines,
    });
    const computed = await computeAttendeeRefund({
      attendeeId: ATTENDEE,
      references: [sessionReference("tax-chain")],
    });
    await assessment(0, await bookingEventGroup("tax-chain"), NO_TAX);
    await assertRejects(() =>
      postTransferGroups(computed.groups, computed.statements),
    );
    await expectNoRefundLegs();
  });

  it("rolls assessment closure back when the atomic refund batch fails", async () => {
    await postChain();
    const computed = await computeAttendeeRefund({
      attendeeId: ATTENDEE,
      references: [sessionReference("tax-chain")],
    });
    await assertRejects(() =>
      postTransferGroups(computed.groups, [
        ...computed.statements,
        sql`INSERT INTO missing_refund_test_table VALUES (1)`,
      ]),
    );
    await expectAllAssessmentsActive();
    expect(
      (await transfersByAccount(attendeeAccount(ATTENDEE))).some((leg) =>
        leg.kind?.startsWith("refund_"),
      ),
    ).toBe(false);
  });

  it("does not call an incomplete physical correction reversal recorded", async () => {
    await postChain();
    const original = (
      await transfersByAccount(attendeeAccount(ATTENDEE))
    ).filter((leg) => leg.eventGroup === "tax-correction-1");
    const partial = await mapRefund({
      occurredAt: BOOKING_AT,
      orderLegs: original,
    });
    await postTransfers(partial.slice(0, 1));
    const reference = sessionReference("tax-chain");
    expect(await recordAttendeeRefund(ATTENDEE, [reference])).toEqual(
      refundLedgerResult([], [reference]),
    );
    await expectAllAssessmentsActive();
    expect(await bookingRefunded()).toBe(0);
  });

  it("a refunded booking keeps its taxed charge as it is", async () => {
    await updateTaxPolicy({ mode: "add_to_total", rateBasisPoints: 2000 });
    const listing = await createTestListing({
      maxAttendees: 10,
      unitPrice: 1000,
    });
    const created = await createBooking(listing.id, {
      adjustments: [{ amount: 500, description: "Delivery", taxable: true }],
    });
    const attendeeId = ((await created.json()) as { attendee: { id: number } })
      .attendee.id;
    // A closed refund writes the next revision as refunded.
    await execute(
      sql`INSERT INTO booking_tax_assessments (booking_group, revision, attendee_id, event_group, state, assessment, occurred_at) SELECT booking_group, revision + 1, attendee_id, 'refund-closed', 'refunded', assessment, occurred_at FROM booking_tax_assessments WHERE attendee_id = ${attendeeId}`,
    );
    const charge = (await transfersByAccount(attendeeAccount(attendeeId))).find(
      (leg) => leg.kind === "manual_attendee_charge",
    );
    if (!charge) throw new Error("The booking holds no charge");
    const { response } = await adminFormPost(
      `/admin/ledger/entries/${charge.id}/edit`,
      {
        amount: "9.00",
        occurredAt: "2026-06-23T10:15",
        returnUrl: "/admin/ledger",
        taxRevision: "1",
      },
    );
    await expectFlashRedirect(
      `/admin/ledger/entries/${charge.id}/edit?return_url=%2Fadmin%2Fledger`,
      "This order was refunded, so its taxed charges cannot change.",
      false,
    )(response);
    expect(
      await queryAll<{ revision: number }>(
        sql`SELECT revision FROM booking_tax_assessments WHERE attendee_id = ${attendeeId} ORDER BY revision`,
      ),
    ).toEqual([{ revision: 0 }, { revision: 1 }]);
    expect(await accountBalance(attendeeAccount(attendeeId))).toBe(-1800);
  });

  it("reports signed tax income without altering cash, and refunds the corrected income", async () => {
    await postChain();
    const group = await bookingEventGroup("tax-chain");
    const row = await queryOne<Record<string, number>>(sql`SELECT
      ${bookingSaleTotalSubquery(literal(ATTENDEE), literal(1), literal(group))} AS price,
      ${orderTotalSubquery("attendee", literal(ATTENDEE))} AS total,
      ${reservationSubtotalSubquery("attendee", literal(ATTENDEE))} AS deposit_base,
      ${externalCashBalanceSubquery("attendee", literal(ATTENDEE))} AS cash`);
    expect(row).toEqual({
      cash: 1000,
      deposit_base: 1000,
      price: 909,
      total: 1000,
    });
    expect((await readTestPart(ledgerTotalsPart(emptyRange))).income).toBe(909);
    const before = await readTestPart(listingMoneyTotalsPart(emptyRange, [1]));
    expect(before.recognisedIncome).toBe(909);
    expect(before.manualAdjustments).toBe(0);
    await recordAttendeeRefund(ATTENDEE, [sessionReference("tax-chain")]);
    const after = await readTestPart(listingMoneyTotalsPart(emptyRange, [1]));
    expect(after.recognisedIncome).toBe(909);
    expect(after.refunds).toBe(909);
    expect(after.netBalance).toBe(0);
  });
});
