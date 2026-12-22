/** Run exported production rejected-session and placeholder completion tails. */
import { mapSequential, range } from "#fp";
import {
  isSessionRejection,
  type MalformedRejection,
  validatedPaymentSession,
} from "#payment/validated-session.ts";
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
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type SubscriptionStart,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";
import {
  type CheckoutAttemptResult,
  type CheckoutCase,
  checkoutPasses,
  configureCheckoutAttempt,
  executeCheckoutAttempt,
  removeCheckoutAnchor,
  seedCheckoutDisposition,
} from "./cancellation-checkout-attempt.ts";
import type { CancellationFacts } from "./cancellation-facts.ts";
import { cancellationRefusalCases } from "./cancellation-support.ts";
import { stubInvoiceRead } from "./renewal-observations.ts";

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
  onAttempt: (fact: CancellationFacts["checkouts"][number]) => Promise<Result>;
};

const deliverCheckoutAttempts = async <Result>(
  delivery: CheckoutDelivery<Result>,
  probe: CheckoutProbe,
): Promise<Result[]> => {
  const { sample, rejection, onAttempt } = delivery;
  using invoices = stubInvoiceRead("missing", []);
  return await mapSequential(async (attempt: number) => {
    configureCheckoutAttempt(sample, attempt, probe);
    const entrypoint =
      sample.placeholder && attempt === 2 ? "placeholder" : "rejected";
    const result = await executeCheckoutAttempt(
      sample,
      attempt,
      rejection,
      entrypoint,
    );
    const fact = await factFor(
      delivery,
      attempt,
      entrypoint,
      probe,
      result,
      invoices.calls.length,
    );
    const observed = await onAttempt(fact);
    await removeCheckoutAnchor(sample, attempt);
    return observed;
  })(range(1, checkoutPasses(sample) + 1));
};

export const observeCheckoutCase = <Result>(
  sample: CheckoutCase,
  publicKey: string,
  onAttempt: (fact: CancellationFacts["checkouts"][number]) => Promise<Result>,
): Promise<Result[]> =>
  withSubscriptionDb(async () => {
    await seedCheckout(publicKey);
    await seedCheckoutDisposition(sample);
    const start = sample.observedStart ?? checkoutStart(sample.start);
    const rejection = checkoutRejection(sample, start);
    return withCheckoutProvider(start, (probe) =>
      deliverCheckoutAttempts({ onAttempt, rejection, sample, start }, probe),
    );
  });

const factFor = async (
  { sample, start, rejection }: CheckoutDelivery<unknown>,
  attempt: number,
  entrypoint: string,
  probeCell: CheckoutProbe,
  { threw, refunded }: CheckoutAttemptResult,
  invoiceReads: number,
): Promise<CancellationFacts["checkouts"][number]> => {
  const probe = probeCell.get();
  return {
    ...(await checkoutReadback(start)),
    attempt,
    cancelIdentityKept: probe.cancelIdentityKept,
    cancels: probe.cancels,
    chargeNamed: rejection.refundable,
    confirmed: probe.confirmed,
    endOrder: probe.endOrder,
    entrypoint,
    heldAtCancel: probe.heldAtCancel,
    invoiceReads,
    observed: probe.providerStatus,
    paymentReference: rejection.paymentReference,
    planAtCancel: probe.planAtCancel,
    readIdentityKept: probe.readIdentityKept,
    readRequestId: probe.readRequestId,
    reads: probe.reads,
    refundBeforeEnd: probe.refundBeforeEnd,
    refunded,
    refundOrder: probe.refundOrder,
    refundReference: probe.refundReference,
    refunds: probe.refunds,
    requestId: probe.requestId,
    scenario: sample.scenario,
    sessionId: rejection.sessionId,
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

export const checkoutFacts = async (): Promise<
  CancellationFacts["checkouts"]
> => {
  const publicKey = await checkoutPublicKey();
  const results = await mapSequential((sample: CheckoutCase) =>
    observeCheckoutCase(sample, publicKey, (fact) => Promise.resolve(fact)),
  )(CHECKOUT_CASES);
  return results.flat();
};
