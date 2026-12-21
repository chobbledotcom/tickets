import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { execute, queryAll } from "#db/client.ts";
import { paymentReferenceIndex } from "#db/payment-reference-store.ts";
import { reserveSession } from "#db/processed-payments.ts";
import {
  createOrLoadRefundAuthority,
  loadRefundAuthorityByReference,
} from "#db/provider-refund-authority.ts";
import { transitionRefundAuthority } from "#db/provider-refund-authority-change.ts";
import { sql, sqlName } from "#db/sql.ts";
import { CLAIM_MIRROR } from "#payment/admit-move.ts";
import {
  armRefundSend,
  rearmKeyedRefund,
  returnRefundToReady,
} from "#payment/refund-authority.ts";
import { returnedRefundMoney } from "#payment/resources.ts";
import { initialRefundState } from "#shared/provider-refunds/state.ts";
import { requestProviderRefund } from "#shared/provider-refunds.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  fakeRefundProvider,
  refundDependencies,
} from "#test/shared/provider-refunds/engine-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { claimCurrentAttendeeRows } from "#test-utils/payment-claim.ts";
import { observePaymentSeam } from "#test-utils/payment-seam.ts";
import {
  chargeMoney,
  completedRefund,
  foundCharge,
} from "#test-utils/payment-state.ts";
import {
  bookedWithPayment,
  taggedPaymentReference,
} from "#test-utils/processed-payments.ts";

/**
 * Write each value into `column` on the session's payment row, then assert the
 * seam refuses the payment it already saw claimed.
 */
const expectClaimGuardFailure = async (
  verify: () => Promise<void>,
  sessionId: string,
  column: "payment_reference_index" | "protected_state",
  values: readonly string[],
): Promise<void> => {
  for (const value of values) {
    await execute(
      sql`UPDATE processed_payments SET ${sqlName(column)} = ${value} WHERE payment_session_id = ${sessionId}`,
    );
  }
  await expect(verify()).rejects.toThrow("Payment claim guard failed");
};

describeWithEnv("payment write guards", { db: true }, () => {
  it("records a changed refund generation even after the authority leaves its armed state", async () => {
    const verify = await observePaymentSeam();
    const reference = taggedPaymentReference("pi_changed_generation");
    const attendeeId = await bookedWithPayment(
      "sess_generation",
      reference.reference,
    );
    await claimCurrentAttendeeRows([attendeeId]);
    const charge = chargeMoney();
    const row = await createOrLoadRefundAuthority({
      captured: charge.captured,
      now: 100,
      reference,
      state: await initialRefundState(reference, 100),
    });
    const armed = requireValue(
      await transitionRefundAuthority(
        row,
        100,
        returnedRefundMoney(charge),
        (state) => ({
          ...armRefundSend(state, 100, 200),
          request: {
            ...state.request,
            generation: state.request.generation + 1,
          },
        }),
      ),
      "The test authority did not change",
    );
    await transitionRefundAuthority(
      armed,
      101,
      returnedRefundMoney(charge),
      (state) =>
        returnRefundToReady(state, state.evidenceRevision + 1, 101, 200),
    );

    await expect(verify()).rejects.toThrow("Payment send guard failed");
  });

  for (const offset of [0, 1]) {
    it(`checks a stored replay at the deadline plus ${offset} ms`, async () => {
      const verify = await observePaymentSeam();
      const reference = taggedPaymentReference("pi_replay_deadline");
      const state = await initialRefundState(reference, 100);
      if (state.request.capability !== "keyed") {
        throw new Error("The replay needs a keyed charge");
      }
      const { identityIndex, replayUntil } = state.request;
      const ready = await createOrLoadRefundAuthority({
        captured: chargeMoney().captured,
        now: 100,
        reference,
        state,
      });
      const armed = requireValue(
        await transitionRefundAuthority(ready, 100, ready.refunded, (row) =>
          armRefundSend(row, 100, 200),
        ),
        "The first send did not arm",
      );
      const at = replayUntil + offset;
      // An incorrect write changes only the send time, not its request.
      const replay = await transitionRefundAuthority(
        armed,
        at,
        armed.refunded,
        (row) => ({
          ...rearmKeyedRefund(row, identityIndex, replayUntil, at + 100),
          armedAt: at,
        }),
      );
      expect(replay?.state).toMatchObject({
        armedAt: at,
        kind: "send_armed",
        request: state.request,
      });
      if (offset === 0) await verify();
      else await expect(verify()).rejects.toThrow("Payment send guard failed");
    });
  }

  it("records an unindexed claim even after its release", async () => {
    const verify = await observePaymentSeam();
    await reserveSession("sess_missing_reference");
    await expectClaimGuardFailure(
      verify,
      "sess_missing_reference",
      "protected_state",
      [CLAIM_MIRROR, ""],
    );
  });

  it("records a claimed reference that was stripped and restored", async () => {
    const verify = await observePaymentSeam();
    const reference = taggedPaymentReference("pi_stripped_reference");
    const attendeeId = await bookedWithPayment(
      "sess_stripped",
      reference.reference,
    );
    await claimCurrentAttendeeRows([attendeeId]);
    await expectClaimGuardFailure(
      verify,
      "sess_stripped",
      "payment_reference_index",
      ["", await paymentReferenceIndex(reference)],
    );
  });

  it("a callback sends under its durable armed authority before any attendee row exists", async () => {
    const verify = await observePaymentSeam();
    const reference = taggedPaymentReference("pi_callback_before_booking");
    const index = await paymentReferenceIndex(reference);
    const provider = fakeRefundProvider(
      "stripe",
      () => Promise.resolve(foundCharge()),
      async (request) => {
        expect(await loadRefundAuthorityByReference(index)).toMatchObject({
          revision: 2,
          state: { kind: "send_armed" },
        });
        expect(
          await queryAll(
            sql`SELECT payment_session_id FROM processed_payments WHERE payment_reference_index = ${index}`,
          ),
        ).toEqual([]);
        return completedRefund(request.charge);
      },
    );
    expect(
      await requestProviderRefund(
        {
          callbackSessionId: "sess_callback_before_booking",
          evidence: { kind: "read_provider" },
          mode: "send",
          reference,
        },
        refundDependencies(provider),
      ),
    ).toMatchObject({
      kind: "returned",
      local: "due",
      reference,
    });
    await verify();
  });
});
