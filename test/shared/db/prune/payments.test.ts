import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import {
  markRefundCompleted,
  markRefundLocalRecorded,
} from "#payment/refund-authority.ts";
import { PRUNE_PAYMENTS_RETENTION_MS } from "#shared/limits.ts";
import { nowMs } from "#shared/now.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookAttendee,
  bookedAttendee,
} from "#test-utils/db-helpers/attendee-payments.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  claimCurrentAttendeeRows,
  staleClaimSlot,
} from "#test-utils/payment-claim.ts";
import {
  finalizeProcessedPayment,
  taggedPaymentReference,
} from "#test-utils/processed-payments.ts";
import {
  addProviderRefundTestCase,
  readyRefundTestState,
} from "#test-utils/provider-refund-cases.ts";
import { runWrite } from "#test-utils/raw-db.ts";
import { readyRefundForTest } from "#test-utils/refund-authority.ts";
import {
  insertClaimedPayment,
  insertFailedPayment,
  insertFinalizedPayment,
  insertUnfinalizedPayment,
  paymentExists,
  postRefundCash,
} from "./helpers.ts";

const oldEnoughToPrune = () =>
  new Date(nowMs() - PRUNE_PAYMENTS_RETENTION_MS - 60_000).toISOString();

const insertOldReferencedPayment = async (
  sessionId: string,
  existingAttendeeId?: number,
) => {
  const attendeeId =
    existingAttendeeId ??
    bookedAttendee(
      await bookAttendee(await createTestListing(), {
        email: `${sessionId}@example.com`,
        name: sessionId,
      }),
    ).id;
  await finalizeProcessedPayment(
    sessionId,
    attendeeId,
    "tok",
    taggedPaymentReference(`pi_${sessionId}`),
  );
  await runWrite(
    sql`UPDATE processed_payments SET processed_at = ${oldEnoughToPrune()} WHERE payment_session_id = ${sessionId}`,
  );
  return attendeeId;
};

const returnCashFor = async (
  sessionId: string,
  attendeeId: number,
  local: "due" | "recorded",
): Promise<void> => {
  await postRefundCash(attendeeId);
  const returned = markRefundCompleted(
    readyRefundForTest("keyed", { identityIndex: `${sessionId}-charge` }),
    30,
    "provider",
  );
  await addProviderRefundTestCase(
    `pi_${sessionId}`,
    local === "recorded" ? markRefundLocalRecorded(returned, 31) : returned,
    "stripe",
  );
};

describeWithEnv("db > prunePayments", { db: true }, () => {
  it("deletes old finalized payments with no useful refund reference", async () => {
    await insertFinalizedPayment("sess_old", oldEnoughToPrune());

    await runDatabasePruning();

    expect(await paymentExists("sess_old")).toBe(false);
  });

  it("keeps old finalized payments while their refund reference is useful", async () => {
    await insertOldReferencedPayment("sess_refund_useful");

    await runDatabasePruning();

    expect(await paymentExists("sess_refund_useful")).toBe(true);
  });

  it("keeps refund evidence not tied to its exact charge", async () => {
    const attendeeId = await insertOldReferencedPayment("sess_refund_done");
    await postRefundCash(attendeeId);

    await runDatabasePruning();

    expect(await paymentExists("sess_refund_done")).toBe(true);
  });

  it("keeps a sibling payment whose own charge was not returned", async () => {
    const returnedSession = "sess_returned_charge";
    const stillPaidSession = "sess_still_paid_charge";
    const attendeeId = await insertOldReferencedPayment(returnedSession);
    await insertOldReferencedPayment(stillPaidSession, attendeeId);
    await returnCashFor(returnedSession, attendeeId, "recorded");

    await runDatabasePruning();

    expect(await paymentExists(returnedSession)).toBe(false);
    expect(await paymentExists(stillPaidSession)).toBe(true);
  });

  it("keeps the payment row that proves an attendee's encrypted payment id", async () => {
    const sessionId = "sess_attendee_provenance";
    const attendeeId = await insertOldReferencedPayment(sessionId);
    await runWrite(
      sql`UPDATE attendees SET pii_payment_session_id = ${sessionId} WHERE id = ${attendeeId}`,
    );
    await returnCashFor(sessionId, attendeeId, "recorded");

    await runDatabasePruning();

    expect(await paymentExists(sessionId)).toBe(true);
  });

  it("keeps the payment after the provider returns cash while local records remain due", async () => {
    const session = "sess_local_record_due";
    const attendee = await insertOldReferencedPayment(session);
    await returnCashFor(session, attendee, "due");

    await runDatabasePruning();

    expect(await paymentExists(session)).toBe(true);
  });

  it("keeps old payment links while canonical refund work is active", async () => {
    const sessionId = "sess_authority_active";
    const attendeeId = await insertOldReferencedPayment(sessionId);
    await postRefundCash(attendeeId);
    await addProviderRefundTestCase(
      `pi_${sessionId}`,
      readyRefundTestState("prune-authority-request"),
      "stripe",
    );

    await runDatabasePruning();

    expect(await paymentExists(sessionId)).toBe(true);
  });

  it("keeps finalized payments within retention window", async () => {
    const recent = new Date(nowMs() - 1000).toISOString();
    await insertFinalizedPayment("sess_recent", recent);

    await runDatabasePruning();

    expect(await paymentExists("sess_recent")).toBe(true);
  });

  it("leaves unfinalized reservations alone regardless of age", async () => {
    await insertUnfinalizedPayment("sess_unfinalized", oldEnoughToPrune());

    await runDatabasePruning();

    expect(await paymentExists("sess_unfinalized")).toBe(true);
  });

  it("deletes recorded terminal failures older than retention window", async () => {
    await insertFailedPayment("sess_failed_old", oldEnoughToPrune());

    await runDatabasePruning();

    expect(await paymentExists("sess_failed_old")).toBe(false);
  });

  it("keeps recorded terminal failures within retention window", async () => {
    const recent = new Date(nowMs() - 1000).toISOString();
    await insertFailedPayment("sess_failed_recent", recent);

    await runDatabasePruning();

    expect(await paymentExists("sess_failed_recent")).toBe(true);
  });

  it("keeps an old row a refund run is holding right now", async () => {
    await insertClaimedPayment("sess_claimed_old", oldEnoughToPrune());

    await runDatabasePruning();

    // Deleting it mid-run would throw away the claim, and a later run could
    // then pay the same money a second time.
    expect(await paymentExists("sess_claimed_old")).toBe(true);
  });
});

describeWithEnv(
  "db > prunePayments > a claim that outlived its run",
  { db: true, encryptionKey: true },
  () => {
    it("keeps the row a lost keyless answer is still holding", async () => {
      const attendeeId = await insertOldReferencedPayment("sess_claim_stale");
      const held = await claimCurrentAttendeeRows([attendeeId]);
      if (held.kind !== "claimed") throw new Error("the claim was refused");
      // A keyless refund whose answer went missing keeps its claim on purpose,
      // so the claim ages past the point where a live run could still hold it.
      await runWrite(
        sql`UPDATE processed_payments SET failure_data = ${await staleClaimSlot(attendeeId)} WHERE payment_session_id = ${"sess_claim_stale"}`,
      );

      await runDatabasePruning();

      // This row is the only record that money may already be on its way back.
      // Deleting it would take the reference index and the returned-money
      // marker with it, and the next run would send the same payout again.
      expect(await paymentExists("sess_claim_stale")).toBe(true);
    });
  },
);
