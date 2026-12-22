/** Run exported production rejected-session and placeholder completion tails. */
import { assertEquals } from "@std/assert";
import { mapSequential, range } from "#fp";
import {
  isSessionRejection,
  type MalformedRejection,
  validatedPaymentSession,
} from "#payment/validated-session.ts";
import { recordCell } from "#scripts/fp.ts";
import {
  CHECKOUT_SESSION,
  checkoutMetadata,
  checkoutPublicKey,
  checkoutReference,
  checkoutStart,
  seedCheckout,
  withCheckoutReplies,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import {
  MODEL_TIME,
  providerSubscription,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  SUBSCRIPTION_NODE_OF,
  type SubscriptionStart,
  SubscriptionStatusSchema,
} from "#shared/subscriptions/plan.ts";
import {
  atCancellation,
  type CheckoutCase,
  checkoutPasses,
  checkoutReadback,
  executeCheckoutAttempt,
  removeCheckoutAnchor,
  seedCheckoutDisposition,
} from "./cancellation-checkout-attempt.ts";
import {
  cancellationRefusalCases,
  stubInvoiceRead,
} from "./renewal-observations.ts";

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

/** Observe every provider target, including earlier attempts on the same checkout. */
const checkoutProvider = (sample: CheckoutCase, start: SubscriptionStart) => {
  const probe = recordCell({
    cancels: 0,
    confirmed: SUBSCRIPTION_NODE_OF[start.status] === "ended",
    endOrder: 0,
    heldAtCancel: 0,
    observed: start.status,
    order: 0,
    planAtCancel: 0,
    reads: 0,
    refundBeforeEnd: 0,
    refundOrder: 0,
    refundReference: "",
    refunds: 0,
    retry: false,
  });
  const reply = (id: string, refused: boolean | undefined) => {
    assertEquals(id, start.id);
    const current = probe.get();
    if (current.retry || refused)
      return (
        sample.refusal ??
        ({ reason: "rejected_request", status: "invalid" } as const)
      );
    const status = sample.end ?? "canceled";
    const ended =
      SUBSCRIPTION_NODE_OF[status] === "ended" && !current.confirmed;
    probe.patch({
      observed: status,
      ...(ended
        ? {
            confirmed: true,
            endOrder: current.order + 1,
            order: current.order + 1,
          }
        : {}),
    });
    return {
      resource: providerSubscription({ ...start, id, status }),
      status: "found" as const,
    };
  };
  const replies = {
    cancel: async (id: string) => {
      const stored = await atCancellation(start.id);
      probe.patch(({ cancels, order }) => ({
        ...stored,
        cancels: cancels + 1,
        order: order + 1,
      }));
      return reply(id, sample.cancelRefused);
    },
    read: (id: string) => {
      probe.patch(({ reads, order }) => ({
        order: order + 1,
        reads: reads + 1,
      }));
      return Promise.resolve(reply(id, sample.readRefused));
    },
    refund: (refundReference: string) => {
      probe.patch(({ confirmed, order, refundBeforeEnd, refunds }) => ({
        order: order + 1,
        refundBeforeEnd: refundBeforeEnd + Number(!confirmed),
        refundOrder: order + 1,
        refundReference,
        refunds: refunds + 1,
      }));
      return true;
    },
    refunds: () => probe.get().refunds,
  };
  return { probe, replies };
};

export const observeCheckoutCase = <Projection>(
  sample: CheckoutCase,
  publicKey: string,
  readProjection?: () => Promise<Projection>,
) =>
  withSubscriptionDb(async () => {
    await seedCheckout(publicKey);
    await seedCheckoutDisposition(sample);
    const start = sample.observedStart ?? checkoutStart(sample.start);
    const rejection = checkoutRejection(sample, start);
    const { probe, replies } = checkoutProvider(sample, start);
    using invoices = stubInvoiceRead("missing", []);
    const deliver = async (attempt: number) => {
      probe.patch({
        retry:
          attempt === 1 &&
          Boolean(
            sample.retry ||
              sample.placeholder ||
              sample.protected === "anchorless",
          ),
      });
      const entrypoint =
        sample.placeholder && attempt === 2 ? "placeholder" : "rejected";
      const result = await executeCheckoutAttempt(
        sample,
        attempt,
        rejection,
        entrypoint,
      );
      const observed = {
        attempt,
        entrypoint,
        invoiceReads: invoices.calls.length,
        probe: probe.get(),
        projection: await readProjection?.(),
        rejection,
        result,
        scenario: sample.scenario,
        start,
        stored: await checkoutReadback(),
      };
      await removeCheckoutAnchor(sample, attempt);
      return observed;
    };
    return await withCheckoutReplies(replies, () =>
      mapSequential(deliver)(range(1, checkoutPasses(sample) + 1)),
    );
  });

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

export const checkoutFacts = async () => {
  const publicKey = await checkoutPublicKey();
  const results = await mapSequential((sample: CheckoutCase) =>
    observeCheckoutCase(sample, publicKey),
  )(CHECKOUT_CASES);
  return results.flat();
};
