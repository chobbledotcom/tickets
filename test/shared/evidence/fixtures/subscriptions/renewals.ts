/** The database and the Stripe replies are local to each run. */
import { mapSequential } from "#fp";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { observeJourney } from "./journey.ts";
import { RENEWAL_CASES } from "./renewal-cases.ts";
import { combinePassFacts, observeCase } from "./renewal-observations.ts";

export const renewalFacts = () =>
  withSubscriptionDb(async () => {
    const cases = await mapSequential(
      ([index, example]: [number, (typeof RENEWAL_CASES)[number]]) =>
        observeCase(example, index),
    )([...RENEWAL_CASES.entries()]);
    const journey = await observeJourney();
    return {
      ...combinePassFacts([...cases, journey]),
      cancelTargets: journey.cancelTargets,
      journeys: journey.journeys,
    };
  });
