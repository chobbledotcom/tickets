import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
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
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import {
  armRefundSend,
  rearmKeyedRefund,
  returnRefundToReady,
} from "#payment/refund-authority.ts";
import { returnedRefundMoney } from "#payment/resources.ts";
import { requestProviderRefund } from "#shared/provider-refunds/index.ts";
import { initialRefundState } from "#shared/provider-refunds/state.ts";
import { requireValue } from "#shared/required-value.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import {
  fakeRefundProvider,
  refundDependencies,
  sendRefundTarget,
} from "#test/shared/provider-refunds/engine-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  claimCurrentAttendeeRows,
  heldSessionIds,
  releaseClaimRows,
} from "#test-utils/payment-claim.ts";
import { observePaymentSeam } from "#test-utils/payment-seam.ts";
import {
  chargeMoney,
  completedRefund,
  foundCharge,
} from "#test-utils/payment-state.ts";
import {
  bookedWithPayment,
  finalizeProcessedPayment,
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

const createReadyAuthority = async (reference: TaggedPaymentReference) => {
  const state = await initialRefundState(reference, 100);
  return createOrLoadRefundAuthority({
    captured: chargeMoney().captured,
    now: 100,
    reference,
    state,
  });
};

const observeRefundCalls = (send: Parameters<typeof fakeRefundProvider>[2]) => {
  const sends = spy(send);
  const provider = fakeRefundProvider(
    "stripe",
    () => Promise.resolve(foundCharge()),
    sends,
  );
  return { provider, sends };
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
    const row = await createReadyAuthority(reference);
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

  it("detects a refund authority that switches provider and then switches back", async () => {
    const verify = await observePaymentSeam();
    const reference = taggedPaymentReference("same-provider-text");
    const row = await createReadyAuthority(reference);
    const other = taggedPaymentReference(reference.reference, "square");
    for (const index of [
      await paymentReferenceIndex(other),
      row.referenceIndex,
    ]) {
      await execute(
        sql`UPDATE payment_charges SET reference_index = ${index} WHERE id = ${row.id}`,
      );
    }
    await expect(verify()).rejects.toThrow("Payment authority guard failed");
  });

  for (const [fault, delay, suffix, extension] of [
    ["none", 0, "", 0],
    ["late", 1, "", 0],
    ["identity", 0, "-other", 0],
    ["deadline", 0, "", 1],
  ] as const) {
    it(`checks a stored replay at the deadline with fault: ${fault}`, async () => {
      const verify = await observePaymentSeam();
      const reference = taggedPaymentReference("pi_replay_deadline");
      const ready = await createReadyAuthority(reference);
      const { state } = ready;
      if (state.request.capability !== "keyed") {
        throw new Error("The replay needs a keyed charge");
      }
      const { identityIndex, replayUntil } = state.request;
      const armed = requireValue(
        await transitionRefundAuthority(ready, 100, ready.refunded, (row) =>
          armRefundSend(row, 100, 200),
        ),
        "The first send did not arm",
      );
      const at = replayUntil + delay;
      const request = {
        ...state.request,
        identityIndex: identityIndex + suffix,
        replayUntil: replayUntil + extension,
      };
      const replay = await transitionRefundAuthority(
        armed,
        at,
        armed.refunded,
        (row) => ({
          ...rearmKeyedRefund(row, identityIndex, replayUntil, at + 100),
          armedAt: at,
          request,
        }),
      );
      expect(replay?.state).toMatchObject({
        armedAt: at,
        kind: "send_armed",
        request,
      });
      if (fault === "none") await verify();
      else await expect(verify()).rejects.toThrow("Payment send guard failed");
    });
  }

  for (const delay of [DAY_MS - 1, DAY_MS, DAY_MS + 1]) {
    it(`checks a Stripe retry ${delay} ms after the claim holder lost the answer`, async () => {
      const verify = await observePaymentSeam();
      const session = "sess_retry_after_release";
      const reference = taggedPaymentReference("pi_retry_after_release");
      const attendee = await bookedWithPayment(session, reference.reference);
      const claim = await claimCurrentAttendeeRows([attendee]);
      if (claim.kind !== "claimed") throw new Error("The claim failed");
      expect(heldSessionIds(claim)).toEqual([session]);
      const { provider, sends } = observeRefundCalls(() =>
        Promise.resolve({ kind: "uncertain", reason: "network_error" }),
      );
      const target = sendRefundTarget(reference);
      const firstReply = await requestProviderRefund(
        target,
        refundDependencies(provider, () => 100),
      );
      expect(firstReply.kind).toBe("pending");
      expect(sends.calls).toHaveLength(1);
      await releaseClaimRows(claim, [session]);
      const retry = await requestProviderRefund(
        target,
        refundDependencies(provider, () => 100 + delay),
      );
      if (delay > DAY_MS) {
        expect(retry).toMatchObject({
          kind: "needs_owner_choice",
          reason: "replay_window_expired",
        });
        expect(sends.calls).toHaveLength(1);
      } else {
        expect(retry.kind).toBe("pending");
        expect(sends.calls).toHaveLength(2);
        const [first, second] = sends.calls;
        expect(requireValue(second, "No Stripe replay").args).toEqual(
          requireValue(first, "No original Stripe call").args,
        );
      }
      await verify();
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
    const sessionId = "sess_callback_before_booking";
    const { provider, sends } = observeRefundCalls(async (request) => {
      const { capability, generation, identityIndex } = request.authorization;
      expect(request.paymentReference).toBe(reference.reference);
      expect(await loadRefundAuthorityByReference(index)).toMatchObject({
        revision: 2,
        state: {
          kind: "send_armed",
          request: { capability, generation, identityIndex },
        },
      });
      expect(
        await queryAll(
          sql`SELECT payment_session_id FROM processed_payments WHERE payment_reference_index = ${index}`,
        ),
      ).toEqual([]);
      return completedRefund(request.charge);
    });
    const dependencies = refundDependencies(provider);
    const callback = sendRefundTarget(reference, sessionId);
    const result = await requestProviderRefund(callback, dependencies);
    expect(result).toMatchObject({
      authority: { referenceIndex: index },
      kind: "returned",
      local: "due",
      reference,
    });

    // A later claim must see this return, but not for the same text at Square.
    const attendeeId = await bookedWithPayment(sessionId, reference.reference);
    const other = "sess_square_same_text";
    await finalizeProcessedPayment(
      other,
      attendeeId,
      "square-ticket",
      taggedPaymentReference(reference.reference, "square"),
    );
    const claim = await claimCurrentAttendeeRows([attendeeId]);
    if (claim.kind !== "claimed") throw new Error("The claim failed");
    expect(heldSessionIds(claim).toSorted()).toEqual([sessionId, other]);
    expect(claim.returned).toEqual(new Set([index]));
    expect(claim.shared).toEqual(new Map());
    expect(
      await requestProviderRefund(sendRefundTarget(reference), dependencies),
    ).toEqual(result);
    await releaseClaimRows(claim, [sessionId, other]);
    expect(await requestProviderRefund(callback, dependencies)).toEqual(result);
    expect(sends.calls).toHaveLength(1);
    await verify();
  });
});
