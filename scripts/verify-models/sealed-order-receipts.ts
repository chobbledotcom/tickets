import { assertEquals } from "@std/assert";
import { execute } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { sql } from "#db/sql.ts";
import { mapSequential, once, unique } from "#fp";
import type { MalformedRejection } from "#payment/validated-session.ts";
import { settlePaymentCallback } from "#routes/api/payment-callback.ts";
import { findHeldAnchor } from "#routes/api/payment-processing/placeholder-resume.ts";
import { settleRejectedCharge } from "#routes/api/payment-processing/rejected-target.ts";
import { tlaRecords } from "#scripts/verify-models/data.ts";
import {
  bundleIsReceipt,
  deletedSubscriptionSession,
  FAILURE_CUTOFF,
  type ObservedRowState,
  observedRowState,
  paidSession,
  type RowState,
  sealedMetadata,
  seedRow,
  settleSubscriptionCallback,
  withSealedCheckout,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  CHECKOUT_SESSION,
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
  seedHonouredCheckout,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import { outcomeOf } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import { withRefundLedgerFault } from "#test-utils/refund-ledger-fault.ts";

/** What one production run left in the payment row and sealed bundle. */
export type ReceiptObservation = {
  readonly row: ObservedRowState;
  readonly wroteReceipt: boolean;
};

/** The rows after which each writer replaces the order with a receipt. */
export type Receipts = {
  readonly rejected: readonly ObservedRowState[];
  readonly settled: readonly ObservedRowState[];
};

/** Observed receipt rows together with the individual scenario readbacks. */
export type ObservedReceipts = Receipts & {
  readonly rejectedCases: readonly ReceiptObservation[];
  readonly settledCases: readonly ReceiptObservation[];
};

/** The rows that receive a receipt when every settled observation leaving the
 * same row agrees. A rule that splits one row stops the producer. */
export const settledReceiptRowsFrom = (
  observations: readonly ReceiptObservation[],
): readonly ObservedRowState[] =>
  [...Map.groupBy(observations, ({ row }) => row).entries()].flatMap(
    ([row, group]) => {
      const answers = new Set(group.map(({ wroteReceipt }) => wroteReceipt));
      if (answers.size !== 1) {
        throw new Error(
          `The results that leave a ${row} row disagree on the receipt.`,
        );
      }
      return answers.has(true) ? [row] : [];
    },
  );

/** The rows after which a refunded rejected charge replaced the order with a
 * receipt. */
export const rejectedReceiptRowsFrom = (
  observations: readonly ReceiptObservation[],
): readonly ObservedRowState[] =>
  unique(
    observations
      .filter(({ wroteReceipt }) => wroteReceipt)
      .map(({ row }) => row),
  );

const readReceiptState = async (
  sessionId: string,
  token: string,
): Promise<ReceiptObservation> => ({
  row: await observedRowState(sessionId),
  wroteReceipt: await bundleIsReceipt(token),
});

/** Run one isolated receipt scenario, returning the bundle token to inspect. */
const observeReceiptCase = (
  publicKey: string,
  run: () => Promise<string>,
  refuseRefund = false,
): Promise<ReceiptObservation> =>
  withSealedCheckout(publicKey, async (probe) => {
    probe.patch({ refundRefused: refuseRefund });
    const token = await run();
    return await readReceiptState(CHECKOUT_SESSION, token);
  });

type SettledScenario = {
  readonly prepare: () => Promise<void>;
  readonly refuseRefund?: boolean;
};

const SETTLED_SCENARIOS: readonly SettledScenario[] = [
  // Fresh booking succeeds.
  { prepare: async () => {} },
  // Replay of a finalized row repairs a missing receipt.
  { prepare: () => seedRow("finalized", CHECKOUT_SESSION) },
  // Deleted listing stores a refunded placeholder.
  {
    prepare: async () => {
      await deleteListing(1);
    },
  },
  // Orphaned ledger replay ends handled with no refund flag.
  { prepare: () => seedHonouredCheckout(true) },
  // Replay of a failed row repairs a missing receipt.
  { prepare: () => seedRow("failed", CHECKOUT_SESSION) },
  // Inactive listing with a refused refund releases the reservation.
  {
    prepare: async () => {
      await execute(sql`UPDATE listings SET active = 0 WHERE id = 1`);
    },
    refuseRefund: true,
  },
  // Another delivery holds the reservation.
  { prepare: () => seedRow("reserved", CHECKOUT_SESSION) },
];

const observeSettledScenario =
  (publicKey: string) =>
  (scenario: SettledScenario): Promise<ReceiptObservation> =>
    observeReceiptCase(
      publicKey,
      async () => {
        await scenario.prepare();
        const session = await paidSession(false);
        await settlePaymentCallback(session);
        return session.metadata.bundle;
      },
      scenario.refuseRefund,
    );

const heldClaim = async (sessionId: string) => {
  const { held } = await findHeldAnchor(checkoutReference, sessionId);
  return requireValue(held, "The failed checkout lost its refund claim.").claim;
};

/** An interrupted placeholder refund keeps its claim and leaves the order whole. */
const observePendingSettledReceipt = (
  publicKey: string,
): Promise<ReceiptObservation> => {
  const start = checkoutStart();
  return withSealedCheckout(
    publicKey,
    async (probe, clock) => {
      const session = await deletedSubscriptionSession(start);
      const answer = await settleSubscriptionCallback(
        session,
        start,
        probe,
        true,
      );
      assertEquals(answer, "retry");
      const receipt = await readReceiptState(
        session.id,
        session.metadata.bundle,
      );
      // The claim belongs to the attendee, not the temporary callback row.
      const claim = await heldClaim(session.id);
      clock.tick(FAILURE_CUTOFF + 1);
      await runDatabasePruning();
      assertEquals(await heldClaim(session.id), claim);
      return receipt;
    },
    start,
  );
};

const malformedRejection = async (
  shape: "valid" | "unreadable",
): Promise<MalformedRejection> => ({
  metadata: await sealedMetadata(shape, false),
  paymentReference: checkoutReference.reference,
  provider: "stripe",
  reason: "malformed_charge",
  refundable: true,
  sessionId: CHECKOUT_SESSION,
});

type RejectedScenario = {
  readonly refuseRefund?: boolean;
  readonly rowBefore: RowState;
  readonly shape: "valid" | "unreadable";
};

/* jscpd:ignore-start -- static rejected-receipt scenario list, not code */
const REJECTED_SCENARIOS: readonly RejectedScenario[] = [
  { rowBefore: "none", shape: "valid" },
  { rowBefore: "none", shape: "unreadable" },
  { rowBefore: "reserved", shape: "valid" },
  { rowBefore: "finalized", shape: "valid" },
  { rowBefore: "failed", shape: "valid" },
  { refuseRefund: true, rowBefore: "none", shape: "valid" },
];
/* jscpd:ignore-end */

const observeRejectedScenario =
  (publicKey: string) =>
  (scenario: RejectedScenario): Promise<ReceiptObservation> =>
    observeReceiptCase(
      publicKey,
      async () => {
        await seedRow(scenario.rowBefore, CHECKOUT_SESSION);
        const rejection = await malformedRejection(scenario.shape);
        await settleRejectedCharge(rejection);
        return rejection.metadata.bundle;
      },
      scenario.refuseRefund,
    );

/** A rejected charge whose money records fail keeps its order until a later
 * delivery finishes the ledger writes and releases the claim. */
const observeInterruptedRejectedReceipt = (
  publicKey: string,
): Promise<readonly ReceiptObservation[]> =>
  withSealedCheckout(publicKey, async () => {
    const rejection = await malformedRejection("valid");
    await outcomeOf<unknown>(
      () => withRefundLedgerFault(() => settleRejectedCharge(rejection)),
      [
        [
          (error) =>
            error instanceof Error &&
            error.message ===
              `Money for session ${CHECKOUT_SESSION} could not be recorded`,
          "retry",
        ],
      ],
    );
    const interrupted = await readReceiptState(
      rejection.sessionId,
      rejection.metadata.bundle,
    );
    await settleRejectedCharge(rejection);
    const resumed = await readReceiptState(
      rejection.sessionId,
      rejection.metadata.bundle,
    );
    return [interrupted, resumed];
  });

/** Observe both receipt writers by executing `settlePaymentCallback` and
 * `settleRejectedCharge` against isolated database fixtures. */
export const observeReceipts = once(async (): Promise<ObservedReceipts> => {
  const publicKey = await checkoutPublicKey();
  const settledCases = [
    ...(await mapSequential(observeSettledScenario(publicKey))(
      SETTLED_SCENARIOS,
    )),
    await observePendingSettledReceipt(publicKey),
  ];
  const rejectedCases = [
    ...(await mapSequential(observeRejectedScenario(publicKey))(
      REJECTED_SCENARIOS,
    )),
    ...(await observeInterruptedRejectedReceipt(publicKey)),
  ];
  return {
    rejected: rejectedReceiptRowsFrom(rejectedCases),
    rejectedCases,
    settled: settledReceiptRowsFrom(settledCases),
    settledCases,
  };
});

export const receiptFields = { rowBefore: "Str" } as const;

const receiptTable = (name: string, rows: readonly ObservedRowState[]) =>
  tlaRecords(
    name,
    receiptFields,
    rows.map((rowBefore) => ({ rowBefore })),
  );

export const receiptTables = (receipts: Receipts) => [
  receiptTable("ReceiptFacts", receipts.settled),
  receiptTable("RejectedReceiptFacts", receipts.rejected),
];
