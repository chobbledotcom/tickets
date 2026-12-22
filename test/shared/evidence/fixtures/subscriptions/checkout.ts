/** Production-backed checkout evidence. No live provider or application DB is used. */
import { mapSequential } from "#fp";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type CheckoutCase,
  checkoutCases,
  observeCheckout,
} from "./checkout-provider.ts";
import { observePlans } from "./checkout-storage.ts";

export const checkoutFacts = () =>
  withSubscriptionDb(async () => {
    const cases = checkoutCases();
    const checkouts = await mapSequential(async (example: CheckoutCase) => {
      const result = await observeCheckout(example);
      const plan = await observePlans(example, result.start);
      return { plan, result };
    })(cases);
    const first = requireValue(cases[0], "Checkout has no calendar domain");
    // A retained row can still have a plan. The local amounts do not imply Stripe acceptance.
    const local: CheckoutCase[] = [0, 3, 9007199254740000].map(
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
      observePlans(example, example.start),
    )(local);
    return {
      plans: [...checkouts.map(({ plan }) => plan), ...localPlans],
      requests: checkouts.map(({ result }) => result),
    };
  });
