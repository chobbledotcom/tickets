/** Run exported production rejected-session and placeholder completion tails. */
import { mapSequential, once, range } from "#fp";
import {
  isSessionRejection,
  type MalformedRejection,
  validatedPaymentSession,
} from "#payment/validated-session.ts";
import {
  type CheckoutCase,
  checkoutPasses,
  configureCheckoutAttempt,
  executeCheckoutAttempt,
  removeCheckoutAnchor,
  seedCheckoutDisposition,
  tamperCheckoutReadback,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-attempt.ts";
import {
  CHECKOUT_SESSION,
  type CheckoutProbe,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReadback,
  checkoutReference,
  checkoutStart,
  seedCheckout,
  withCheckoutProvider,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import type {
  CancellationFacts,
  CancellationFault,
} from "#scripts/verify-models/subscriptions/cancellation-facts.ts";
import {
  cancellationProbeFacts,
  cancellationRefusalCases,
} from "#scripts/verify-models/subscriptions/cancellation-support.ts";
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type SubscriptionStart,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";

const isMalformedCharge = (
  result: ReturnType<typeof validatedPaymentSession>,
): result is MalformedRejection =>
  isSessionRejection(result) && result.reason === "malformed_charge";

/** The real session boundary refuses each synthetic session. An unpaid
 * session names no charge. */
const checkoutRejection = (
  sample: CheckoutCase,
  start: SubscriptionStart,
): MalformedRejection => {
  const refused = validatedPaymentSession({
    amountTotal: null,
    createdAt: MODEL_TIME,
    currency: "GBP",
    id: CHECKOUT_SESSION,
    metadata: checkoutMetadata(sample.shape ?? "valid"),
    paymentReference: sample.unpaid
      ? ""
      : (sample.observedReference ?? checkoutReference.reference),
    paymentStatus: sample.unpaid ? "unpaid" : "paid",
    provider: "stripe",
    subscription: start,
  });
  return requireValue(
    [refused].find(isMalformedCharge),
    "The session boundary did not refuse the model checkout",
  );
};

type CheckoutDelivery<Result> = {
  sample: CheckoutCase;
  start: SubscriptionStart;
  rejection: MalformedRejection;
  fault: CancellationFault;
  onAttempt: (fact: CancellationFacts["checkouts"][number]) => Promise<Result>;
};

const deliverCheckoutAttempts = <Result>(
  delivery: CheckoutDelivery<Result>,
  probe: CheckoutProbe,
): Promise<Result[]> => {
  const { sample, start, rejection, fault, onAttempt } = delivery;
  return mapSequential(async (attempt: number) => {
    configureCheckoutAttempt(sample, attempt, probe);
    const entrypoint =
      sample.placeholder && attempt === 2 ? "placeholder" : "rejected";
    const result = await executeCheckoutAttempt(
      sample,
      attempt,
      rejection,
      entrypoint,
    );
    await tamperCheckoutReadback(sample, attempt, fault);
    const fact = await factFor(
      sample,
      attempt,
      entrypoint,
      start,
      probe,
      result.threw,
      result.refunded,
    );
    const observed = await onAttempt(fact);
    await removeCheckoutAnchor(sample, attempt);
    return observed;
  })(range(1, checkoutPasses(sample) + 1));
};

export const observeCheckoutCase = <Result>(
  sample: CheckoutCase,
  publicKey: string,
  fault: CancellationFault,
  onAttempt: (fact: CancellationFacts["checkouts"][number]) => Promise<Result>,
): Promise<Result[]> =>
  withSubscriptionDb(async () => {
    await seedCheckout(publicKey);
    await seedCheckoutDisposition(sample);
    const start = sample.observedStart ?? checkoutStart(sample.start);
    const rejection = checkoutRejection(sample, start);
    const activeFault =
      sample.scenario === "retry" ||
      (sample.scenario === "read-ended" &&
        fault === "wrong-checkout-subscription-read")
        ? fault
        : "none";
    return withCheckoutProvider(start, activeFault, (probe) =>
      deliverCheckoutAttempts(
        { fault, onAttempt, rejection, sample, start },
        probe,
      ),
    );
  });

const checkoutCase = (
  sample: CheckoutCase,
  publicKey: string,
  fault: CancellationFault,
): Promise<CancellationFacts["checkouts"]> =>
  observeCheckoutCase(sample, publicKey, fault, (fact) =>
    Promise.resolve(fact),
  );

const factFor = async (
  sample: CheckoutCase,
  attempt: number,
  entrypoint: string,
  start: SubscriptionStart,
  probeCell: CheckoutProbe,
  threw: boolean,
  refunded: boolean,
): Promise<CancellationFacts["checkouts"][number]> => {
  const probe = probeCell.get();
  return {
    ...cancellationProbeFacts(probe),
    attempt,
    scenario: sample.scenario,
    ...(await checkoutReadback(start)),
    chargeNamed: !sample.unpaid,
    confirmed: probe.confirmed,
    disposition:
      sample.protected ??
      (sample.shape === "foreign"
        ? "foreign"
        : sample.shape === "unreadable"
          ? "unreadable"
          : "failed"),
    endOrder: probe.endOrder,
    entrypoint,
    heldAtCancel: probe.heldAtCancel,
    observed: probe.providerStatus,
    owned: sample.shape !== "foreign",
    paymentReference: sample.unpaid ? "" : checkoutReference.reference,
    planAtCancel: probe.planAtCancel,
    refundBeforeEnd: probe.refundBeforeEnd,
    refunded,
    refundOrder: probe.refundOrder,
    refundReference: probe.refundReference,
    refunds: probe.refunds,
    sessionId: CHECKOUT_SESSION,
    signedOrder: sample.shape !== "unreadable" && sample.shape !== "foreign",
    start: start.status,
    subscriptionId: start.id,
    threw,
  };
};

const CHECKOUT_CASES: readonly CheckoutCase[] = [
  { retry: true, scenario: "retry" },
  { placeholder: true, scenario: "placeholder" },
  { interruption: true, scenario: "ledger-interrupted" },
  { cancelRefused: true, scenario: "read-ended" },
  ...cancellationRefusalCases("both", {
    cancelRefused: true,
    readRefused: true,
  }),
  { scenario: "already-ended", start: "canceled" },
  { scenario: "unreadable", shape: "unreadable" },
  { scenario: "foreign", shape: "foreign" },
  { scenario: "unpaid-charge", unpaid: true },
  ...(["booked", "orphaned", "occupied", "anchorless"] as const).map(
    (protectedCase) => ({
      protected: protectedCase,
      scenario: protectedCase,
    }),
  ),
  ...SubscriptionStatusSchema.options.map((status) => ({
    scenario: `failed-start-${status}`,
    start: status,
  })),
  ...SubscriptionStatusSchema.options.map((status) => ({
    end: status,
    scenario: `failed-end-${status}`,
  })),
];

/** The one checkout scenario each checkout-side fault changes. */
/* jscpd:ignore-start -- static data, not code */
const CHECKOUT_FAULT_SCENARIO: Partial<Record<CancellationFault, string>> = {
  "anchorless-plan-loss": "anchorless",
  "duplicate-refund": "retry",
  "false-local-completion": "retry",
  "refund-before-confirmed-end": "retry",
  "wrong-checkout-subscription-read": "read-ended",
};
/* jscpd:ignore-end */

const cleanCheckoutFacts = once(
  async (): Promise<CancellationFacts["checkouts"]> => {
    const key = await checkoutPublicKey();
    return (
      await mapSequential((sample: CheckoutCase) =>
        checkoutCase(sample, key, "none"),
      )(CHECKOUT_CASES)
    ).flat();
  },
);

export const checkoutFacts = async (
  fault: CancellationFault,
): Promise<CancellationFacts["checkouts"]> => {
  const clean = structuredClone(await cleanCheckoutFacts());
  const targetScenario = CHECKOUT_FAULT_SCENARIO[fault];
  if (targetScenario === undefined) return clean;
  const sample = requireValue(
    CHECKOUT_CASES.find((entry) => entry.scenario === targetScenario),
    `Missing checkout case for fault: ${fault}`,
  );
  const replacement = await checkoutCase(
    sample,
    await checkoutPublicKey(),
    fault,
  );
  const firstIndex = clean.findIndex(
    (fact) => fact.scenario === targetScenario,
  );
  const withoutTarget = clean.filter(
    (fact) => fact.scenario !== targetScenario,
  );
  return [
    ...withoutTarget.slice(0, firstIndex),
    ...replacement,
    ...withoutTarget.slice(firstIndex),
  ];
};
