import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { attendeeAccount } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  MANUAL_ATTENDEE_CHARGE,
  postManualLedgerEntry,
} from "#accounting/manual-entries.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import {
  attendeeStatuses,
  requirePaidDefaultStatus,
} from "#db/attendee-statuses.ts";
import {
  getAttendeeBalanceState,
  getAttendeeOrderSummary,
  settleAttendeeBalance,
} from "#db/attendees/balance.ts";
import { getDb } from "#db/client.ts";
import { cancelInvoice, createInvoiceOrNull } from "#db/invoices.ts";
import { balanceFinalizeStatements } from "#db/payment-finalize.ts";
import { reserveSession } from "#db/processed-payments.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { recordAttendeeRefund } from "#shared/refund-ledger/record.ts";
import { getAttendeeActivityLog } from "#test-utils/activity-log.ts";
import {
  createNonReservationAttendee,
  createReservedAttendee,
  settle,
} from "#test-utils/balance.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { historicalPaymentReferenceStorage } from "#test-utils/historical-payment-references.ts";
import { invoiceInput, storeInvoice } from "#test-utils/invoices.ts";
import { postListingSale } from "#test-utils/ledger.ts";
import { expectRefundReferences } from "#test-utils/payment-references.ts";
import {
  getProcessedPayment,
  taggedPaymentReference,
} from "#test-utils/processed-payments.ts";
import { refundLedgerResult } from "#test-utils/refund-ledger.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** Assert the order-summary facts a test cares about: what was paid, the full
 *  order price, the reservation share, the line count and the total quantity.
 *  A fact the caller leaves out stays unchecked. */
const expectOrderSummary = async (
  attendeeId: number,
  expected: Partial<{
    depositPaid: number;
    fullPrice: number;
    lineCount: number;
    reservationSubtotal: number;
    totalQuantity: number;
  }>,
): Promise<void> => {
  const summary = await getAttendeeOrderSummary(attendeeId);
  expect({
    depositPaid: summary.depositPaid,
    fullPrice: summary.fullPrice,
    lineCount: summary.lines.length,
    reservationSubtotal: summary.reservationSubtotal,
    totalQuantity: summary.totalQuantity,
  }).toMatchObject(expected);
};

const chargeAgain = (attendeeId: number) =>
  postManualLedgerEntry({
    account: attendeeAccount(attendeeId),
    amount: 1500,
    occurredAt: "2026-06-22T00:00:00.000Z",
    postedBy: "owner",
    type: MANUAL_ATTENDEE_CHARGE,
  });

describeWithEnv("db > settle attendee balance", { db: true }, () => {
  it("clears the balance, moves to the paid status and logs it", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const paid = await requirePaidDefaultStatus();
    const settlement = settle();

    const result = await settleAttendeeBalance(attendeeId, 1500, settlement);
    expect(result).toEqual({ settled: true });
    const state = await getAttendeeBalanceState(attendeeId);
    expect(state?.remainingBalance).toBe(0);
    expect(state?.statusId).toBe(paid.id);

    const log = await getAttendeeActivityLog(attendeeId);
    expect(log).toHaveLength(1);
    assertStringIncludes(log[0]!.message, "Reservation balance paid");

    const { rows } = await getDb().execute(
      sql`SELECT event_group, reference FROM transfers WHERE kind = ${KIND.payment} AND dest_id = ${String(attendeeId)} AND amount = ${1500}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event_group).toBe(
      await eventGroup(["balance", settlement.id]),
    );
    expect(rows[0]!.reference).toBe(
      await legReference(["balance", settlement.id, KIND.payment]),
    );
  });

  it("clears a non-reservation balance without replacing its status", async () => {
    const { attendeeId } = await createNonReservationAttendee(1500);
    const before = await getAttendeeBalanceState(attendeeId);

    const result = await settleAttendeeBalance(attendeeId, 1500, settle());
    expect(result.settled).toBe(true);

    const after = await getAttendeeBalanceState(attendeeId);
    expect(after?.remainingBalance).toBe(0);
    expect(after?.statusId).toBe(before?.statusId);
  });

  it("finalizes a balance session with its provider reference only when the amount still matches", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await reserveSession("balance-ref-ok");

    await settleAttendeeBalance(
      attendeeId,
      1500,
      settle("balance-ref-ok"),
      await balanceFinalizeStatements(
        "balance-ref-ok",
        attendeeId,
        1500,
        taggedPaymentReference("pi_balance_ok"),
      ),
    );

    const row = await getProcessedPayment("balance-ref-ok");
    expect(row?.attendeeId).toBe(attendeeId);
    assert(!row!.paymentReference.includes("pi_balance_ok"));
    await expectRefundReferences(attendeeId, ["pi_balance_ok"]);
  });

  // The fault this closes: a refund run compares the attendee's whole set of
  // charges once and then works from that snapshot. A balance landing
  // underneath it is refunded by nobody, and the run reports success. The
  // callback must stand down and retry rather than write.
  it("refuses to finalize a balance while a refund run holds the attendee", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    // Their deposit charge, with a refund run holding it.
    await reserveSession("deposit-held");
    await getDb().execute(
      sql`UPDATE processed_payments SET attendee_id = ${attendeeId}, protected_state = 'claim'
        WHERE payment_session_id = ${"deposit-held"}`,
    );
    await reserveSession("balance-held");

    await expect(
      settleAttendeeBalance(
        attendeeId,
        1500,
        settle("balance-held"),
        await balanceFinalizeStatements(
          "balance-held",
          attendeeId,
          1500,
          taggedPaymentReference("pi_balance_held"),
        ),
      ),
    ).rejects.toThrow();

    const row = await getProcessedPayment("balance-held");
    expect(row?.attendeeId).toBe(null);
    await expectRefundReferences(attendeeId, []);
  });

  it("refuses a tagged balance while another attendee holds its old raw identity", async () => {
    const holder = await createReservedAttendee(1);
    const target = await createReservedAttendee(1500);
    const reference = "pi_alias_held_elsewhere";
    const stored = await historicalPaymentReferenceStorage(reference);
    await reserveSession("legacy-alias-held");
    await getDb().execute(sql`UPDATE processed_payments
               SET attendee_id = ${holder.attendeeId}, payment_reference = ${stored.encrypted},
                   payment_reference_index = ${stored.index}, protected_state = 'claim'
             WHERE payment_session_id = ${"legacy-alias-held"}`);
    await reserveSession("balance-alias-refused");

    await expect(
      settleAttendeeBalance(
        target.attendeeId,
        1500,
        settle("balance-alias-refused"),
        await balanceFinalizeStatements(
          "balance-alias-refused",
          target.attendeeId,
          1500,
          taggedPaymentReference(reference),
        ),
      ),
    ).rejects.toThrow();

    expect(
      (await getProcessedPayment("balance-alias-refused"))?.attendeeId,
    ).toBe(null);
  });

  it("does not finalize a balance session reference on amount mismatch", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await reserveSession("balance-ref-mismatch");

    const result = await settleAttendeeBalance(
      attendeeId,
      1000,
      settle("balance-ref-mismatch"),
      await balanceFinalizeStatements(
        "balance-ref-mismatch",
        attendeeId,
        1000,
        taggedPaymentReference("pi_balance_mismatch"),
      ),
    );

    expect(result).toEqual({ reason: "amount_mismatch", settled: false });
    const row = await getProcessedPayment("balance-ref-mismatch");
    expect(row?.attendeeId).toBe(null);
    expect(row?.paymentReference).toBe("");
  });

  it("is idempotent once the balance is cleared", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await settleAttendeeBalance(attendeeId, 1500, settle());
    expect(await settleAttendeeBalance(attendeeId, 1500, settle())).toEqual({
      reason: "nothing_owed",
      settled: false,
    });
  });

  it("settles a one-penny balance", async () => {
    const { attendeeId } = await createReservedAttendee(1);
    expect(await settleAttendeeBalance(attendeeId, 1, settle())).toEqual({
      settled: true,
    });
    expect((await getAttendeeBalanceState(attendeeId))?.remainingBalance).toBe(
      0,
    );
  });

  it("reports not_found for a missing attendee", async () => {
    expect(await settleAttendeeBalance(9999, 1500, settle())).toEqual({
      reason: "not_found",
      settled: false,
    });
  });

  it("refuses to settle when the live balance no longer matches what was paid", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    // The checkout was created for 1000, but the live balance is 1500 (e.g. the
    // owner raised it after checkout). Settling must be refused rather than
    // clearing the wrong 1500 for a 1000 payment.
    expect(await settleAttendeeBalance(attendeeId, 1000, settle())).toEqual({
      reason: "amount_mismatch",
      settled: false,
    });
    // The attendee is left untouched — balance intact, nothing folded in.
    const state = await getAttendeeBalanceState(attendeeId);
    expect(state?.remainingBalance).toBe(1500);
  });

  it("settles exactly once when two callbacks race for the same amount", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const [a, b] = await Promise.all([
      settleAttendeeBalance(attendeeId, 1500, settle()),
      settleAttendeeBalance(attendeeId, 1500, settle()),
    ]);
    // One settles; the other finds the balance already cleared.
    expect([a, b].filter((r) => r.settled)).toHaveLength(1);
    const state = await getAttendeeBalanceState(attendeeId);
    expect(state?.remainingBalance).toBe(0);
  });

  it("fails when no paid-default status is configured", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await getDb().execute(
      sql`UPDATE attendee_statuses SET is_paid_default = 0`,
    );
    attendeeStatuses.invalidate();
    await expect(
      settleAttendeeBalance(attendeeId, 1500, settle()),
    ).rejects.toThrow(
      "No customer status has the required is_paid_default flag",
    );
    const state = await getAttendeeBalanceState(attendeeId);
    expect(state?.remainingBalance).toBe(1500);
  });

  it("settles an attendee that has no booking lines", async () => {
    await getDb().execute(
      sql`INSERT INTO attendees (created, pii_blob) VALUES ('2024-01-01T00:00:00Z', '')`,
    );
    const { rows } = await getDb().execute(
      sql`SELECT id FROM attendees ORDER BY id DESC LIMIT 1`,
    );
    const attendeeId = Number(rows[0]!.id);
    // Owe £9 in the ledger with no listing_attendees row: a sale to a listing
    // with no booking row, nothing paid. The settle clears it and, finding no
    // booking line, attributes no listing.
    await postListingSale({
      amountPaid: 0,
      attendeeId,
      gross: 900,
      listingId: 98765,
    });
    const result = await settleAttendeeBalance(attendeeId, 900, settle());
    expect(result).toEqual({ settled: true });
    const log = await getAttendeeActivityLog(attendeeId);
    expect(log).toHaveLength(1);
    expect(log[0]!.listingId).toBe(null);
  });

  it("order summary is empty for an attendee with no bookings", async () => {
    await getDb().execute(
      sql`INSERT INTO attendees (created, pii_blob) VALUES ('2024-01-01T00:00:00Z', '')`,
    );
    const { rows } = await getDb().execute(
      sql`SELECT id FROM attendees ORDER BY id DESC LIMIT 1`,
    );
    await expectOrderSummary(Number(rows[0]!.id), {
      depositPaid: 0,
      fullPrice: 0,
      lineCount: 0,
      totalQuantity: 0,
    });
  });

  it("order summary combines cash paid with the outstanding balance", async () => {
    const { attendeeId } = await createReservedAttendee(1500);

    await expectOrderSummary(attendeeId, {
      depositPaid: 100,
      fullPrice: 1600,
    });
  });

  it("order summary uses recorded payments when attendee state is missing", async () => {
    const listing = await createTestListing({
      maxAttendees: 10,
      thankYouUrl: "https://example.com",
      unitPrice: 1000,
    });
    await getDb().execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity) VALUES (${listing.id}, ${999999}, 2)`,
    );
    // price_paid projects from the ledger: post the 300 sale leg for this row.
    await postListingSale({
      attendeeId: 999999,
      gross: 300,
      listingId: listing.id,
    });

    await expectOrderSummary(999999, {
      depositPaid: 300,
      fullPrice: 300,
      lineCount: 1,
      totalQuantity: 2,
    });
  });

  it("order summary preserves the original order price after a full refund", async () => {
    const { attendeeId, listingId } = await createReservedAttendee(0);
    const reference = {
      index: `sale-${listingId}-${attendeeId}`,
      sessionIds: [`sale-${listingId}-${attendeeId}`],
    };
    const result = await recordAttendeeRefund(attendeeId, [reference]);

    expect(result).toEqual(refundLedgerResult([reference]));
    await expectOrderSummary(attendeeId, { depositPaid: 0, fullPrice: 100 });
  });

  it("order summary includes a later manual attendee charge", async () => {
    const { attendeeId } = await createReservedAttendee(0);
    await chargeAgain(attendeeId);

    await expectOrderSummary(attendeeId, {
      depositPaid: 100,
      fullPrice: 1600,
      reservationSubtotal: 100,
    });
  });

  it("order summary skips bookings whose listing no longer exists", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    await getDb().execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity) VALUES (98765, ${attendeeId}, 1)`,
    );
    // Only the real listing is included; the dangling row is dropped.
    await expectOrderSummary(attendeeId, { lineCount: 1 });
  });

  it("order summary loads booking listings with one joined read", async () => {
    const { attendeeId, listingId } = await createReservedAttendee(1500);
    const one = await withRequestContext(async () => {
      enableQueryLog();
      const summary = await getAttendeeOrderSummary(attendeeId);
      return { queryCount: getQueryLog().length, summary };
    });
    const otherListing = await createTestListing({
      maxAttendees: 10,
      thankYouUrl: "https://example.com/other",
      unitPrice: 1200,
    });
    await getDb().execute(
      sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity) VALUES (${otherListing.id}, ${attendeeId}, 2)`,
    );

    const multiple = await withRequestContext(async () => {
      enableQueryLog();
      const summary = await getAttendeeOrderSummary(attendeeId);
      return { queryCount: getQueryLog().length, summary };
    });

    expect(one.summary.lines.map((line) => line.listingId)).toEqual([
      listingId,
    ]);
    expect(multiple.summary.lines.map((line) => line.listingId)).toEqual([
      listingId,
      otherListing.id,
    ]);
    expect(one.queryCount).toBe(2);
    expect(multiple.queryCount).toBe(one.queryCount);
  });

  it("refuses the invoice if the balance settles before the insert", async () => {
    const { attendeeId } = await createReservedAttendee(1500);
    const draft = await invoiceInput(attendeeId, 1);
    const result = await settleAttendeeBalance(attendeeId, 1500, settle());
    expect(result.settled).toBe(true);
    expect(await createInvoiceOrNull(draft)).toBeNull();
    expect(await records.invoices.find(draft.id)).toBeNull();
  });

  for (const first of [1, 2]) {
    it(`settles only the open replacement after invoice ${first} closes`, async () => {
      const { attendeeId } = await createReservedAttendee(1500);
      const other = await createReservedAttendee(1500);
      const second = 3 - first;
      const { invoice: neighbour } = await storeInvoice(other.attendeeId, 3);
      const { invoice: original } = await storeInvoice(attendeeId, first);
      expect(await cancelInvoice(second)).toBe(false);
      const draft = await invoiceInput(attendeeId, second);
      expect(await createInvoiceOrNull(draft)).toBeNull();
      expect(await records.invoices.find(second)).toBeNull();
      expect(await records.invoices.find(first)).toEqual(original);
      expect(await cancelInvoice(first)).toBe(true);
      const cancelled = { ...original, status: "cancelled" };
      const { invoice: replacement } = await storeInvoice(attendeeId, second);
      expect(await cancelInvoice(first)).toBe(false);
      expect(await records.invoices.find(first)).toEqual(cancelled);
      for (const stale of [1499, 1501]) {
        const result = await settleAttendeeBalance(attendeeId, stale, settle());
        expect(result).toEqual({ reason: "amount_mismatch", settled: false });
        expect(await records.invoices.find(second)).toEqual(replacement);
      }
      expect(await settleAttendeeBalance(attendeeId, 1500, settle())).toEqual({
        settled: true,
      });
      expect(await cancelInvoice(second)).toBe(false);
      const paid = { ...replacement, status: "paid" };
      expect(await records.invoices.find(second)).toEqual(paid);
      await chargeAgain(attendeeId);
      const { invoice: latest } = await storeInvoice(attendeeId, 4);
      const next = settle("next");
      const result = await settleAttendeeBalance(attendeeId, 1500, next);
      expect(result).toEqual({ settled: true });
      expect(await records.invoices.find(4)).toEqual({
        ...latest,
        status: "paid",
      });
      expect(await records.invoices.find(second)).toEqual(paid);
      expect(await records.invoices.find(first)).toEqual(cancelled);
      expect(await records.invoices.find(3)).toEqual(neighbour);
    });
  }

  for (const [before, after] of [
    ["new", "paid"],
    ["cancelled", "cancelled"],
  ] as const) {
    it(`settles a ${before} invoice with status ${after}`, async () => {
      const { attendeeId } = await createReservedAttendee(1500);
      const { invoice } = await storeInvoice(attendeeId);
      if (before === "cancelled") await cancelInvoice(invoice.id);

      const result = await settleAttendeeBalance(attendeeId, 1500, settle());

      expect(result.settled).toBe(true);
      expect((await records.invoices.find(invoice.id))?.status).toBe(after);
    });
  }
});
