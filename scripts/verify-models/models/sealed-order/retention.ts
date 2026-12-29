import {
  linkCheckoutBundleToSession,
  openCheckoutBundle,
  sealCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { readSessionPaymentOrNull } from "#db/processed-payments.ts";
import { runDatabasePruning } from "#db/prune.ts";
import { mapSequential, once, sortedNumbers } from "#fp";
import type { TlaFact } from "#scripts/verify-models/compiler/data.ts";
import { CHECKOUT_SESSION } from "#scripts/verify-models/fixtures/checkout.ts";
import {
  moveClockTo,
  withModelClock,
} from "#scripts/verify-models/fixtures/db.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { seedRow } from "./checkout.ts";

export const retentionFields = {
  age: "Int",
  deadline: "Int",
  provider: "Str",
  removed: "Bool",
  removedFailure: "Bool",
} as const;

type RetentionFact = TlaFact<typeof retentionFields>;

/** Stripe can take payment for one day and Square for 180 days. Allow
 * three more days for retries. Neither limit comes from the cleanup job. */
const RETRY_DEADLINES = {
  square: 183 * DAY_MS,
  stripe: 4 * DAY_MS,
} as const;
type CardProvider = keyof typeof RETRY_DEADLINES;

/** This example uses the default site policy, not a custom retention period. */
export const FAILURE_CUTOFF = 90 * DAY_MS;
export const STRIPE_CLEANUP_AGE = 5 * DAY_MS + 1;

/** Use independent provider bounds. Observe deletion through the real prune. */
const retentionFor = (provider: CardProvider): Promise<RetentionFact[]> =>
  withModelClock(async (clock) => {
    const deadline = RETRY_DEADLINES[provider];
    const ages = sortedNumbers([
      0,
      2 * DAY_MS,
      deadline - 1,
      deadline,
      deadline + 1,
      STRIPE_CLEANUP_AGE - 1,
      STRIPE_CLEANUP_AGE,
      FAILURE_CUTOFF - 1,
      FAILURE_CUTOFF,
      FAILURE_CUTOFF + 1,
    ]);
    const token = await sealCheckoutBundle({});
    if (provider === "square") {
      // Seal before the provider creates the link.
      clock.tick(DAY_MS);
      await linkCheckoutBundleToSession(token, CHECKOUT_SESSION);
    }
    await seedRow("failed", CHECKOUT_SESSION);
    const start = clock.now;
    const factAt = async (age: number): Promise<RetentionFact> => {
      moveClockTo(clock, start + age);
      await runDatabasePruning();
      return {
        age,
        deadline,
        provider,
        removed: (await openCheckoutBundle(token)).status === "missing",
        removedFailure:
          (await readSessionPaymentOrNull(CHECKOUT_SESSION)) === null,
      };
    };
    return await mapSequential(factAt)(ages);
  });

/** The unprotected failure starts at the same time as the provider clock. */
export const observeRetention = once(async () => [
  ...(await retentionFor("stripe")),
  ...(await retentionFor("square")),
]);
