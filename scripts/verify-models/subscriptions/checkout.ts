/** Production-backed checkout evidence. No live provider or application DB is used. */
import { mapSequential } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import {
  type CheckoutBoundary,
  type CheckoutCase,
  checkoutCases,
  observeCheckout,
} from "./checkout-provider.ts";
import { observePlans } from "./checkout-storage.ts";
import { withSubscriptionDb } from "./environment.ts";

export const checkoutFacts = (boundary: CheckoutBoundary = {}) =>
  withSubscriptionDb(async () => {
    const cases = checkoutCases();
    const checkoutRuns = await mapSequential(async (example: CheckoutCase) => {
      const observed = await observeCheckout(example, boundary);
      const plans = await observePlans(example, observed.start, boundary);
      return { plans, request: observed.request };
    })(cases);
    const first = requireValue(cases[0], "Checkout has no calendar domain");
    // These supplied amounts check local attachment arithmetic, not Stripe price
    // acceptance. A quantity-zero retained row can still have a live plan.
    const localCases: CheckoutCase[] = [0, 3, 9007199254740000].map(
      (amount, offset) => {
        const index = cases.length + offset + 1;
        return {
          ...first,
          index,
          policy: {
            mode: "calculate_from_total",
            rateBasisPoints: offset === 1 ? 10000 : 0,
          } as const,
          quantity: 0,
          scenario: `local-${index}`,
          start: {
            ...first.start,
            amount,
            id: `sub_local_${index}`,
            listingId: index * 10 + 1,
          },
        };
      },
    );
    const localPlans = await mapSequential((example: CheckoutCase) =>
      observePlans(example, example.start, boundary),
    )(localCases);
    return {
      plans: [
        ...checkoutRuns.flatMap((run) => run.plans),
        ...localPlans.flat(),
      ],
      requests: checkoutRuns.map((run) => run.request),
    };
  });
