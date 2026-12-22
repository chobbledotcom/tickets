import { runDatabasePruning } from "#db/prune.ts";
import { mapSequential, once } from "#fp";
import type { TlaFact } from "#scripts/verify-models/data.ts";
import {
  deliverySource,
  hasLostOrderAlarm,
  storedBundle,
} from "#scripts/verify-models/sealed-order-deliveries.ts";
import {
  deletedSubscriptionSession,
  observedRowState,
  STRIPE_CLEANUP_AGE,
  settleSubscriptionCallback,
  withSealedCheckout,
} from "#scripts/verify-models/sealed-order-observed.ts";
import {
  checkoutPublicKey,
  checkoutStart,
  refundReadback,
} from "#scripts/verify-models/subscriptions/cancellation-checkout-fixture.ts";
import { moveClockTo } from "#scripts/verify-models/subscriptions/environment.ts";
import { DAY_MS } from "#shared/time-constants.ts";

/* jscpd:ignore-start -- static data, not code */
export const refundFields = {
  age: "Int",
  alarms: "Bool",
  answer: "Str",
  bundle: "Str",
  bundleAfter: "Str",
  held: "Int",
  pass: "Int",
  paymentLegs: "Int",
  places: "Int",
  plans: "Int",
  referenceMatches: "Bool",
  refundCash: "Int",
  refundLegs: "Int",
  refundsAfter: "Int",
  refundsBefore: "Int",
  refused: "Bool",
  returned: "Int",
  rowAfter: "Str",
  rowBefore: "Str",
} as const;
/* jscpd:ignore-end */

/** No new checkout between attempts. The callback must resume the same
 * claim when the order goes, then replay the completed refund without a send. */
export const observeRefunds = once(async () =>
  withSealedCheckout(await checkoutPublicKey(), async (probe, clock) => {
    const createdAt = clock.now;
    const start = checkoutStart();
    const session = await deletedSubscriptionSession(start);
    clock.tick(2 * DAY_MS);
    const attempt = async (
      pass: number,
    ): Promise<TlaFact<typeof refundFields>> => {
      if (pass === 2) {
        moveClockTo(clock, createdAt + STRIPE_CLEANUP_AGE);
        await runDatabasePruning();
      }
      const age = Date.now() - createdAt;
      const source = await deliverySource(session, probe);
      const refused = pass <= 2;
      const answer = await settleSubscriptionCallback(
        session,
        start,
        probe,
        refused,
      );
      const provider = probe.get();
      return {
        ...source,
        ...(await refundReadback()),
        age,
        alarms: await hasLostOrderAlarm(),
        answer,
        bundleAfter: await storedBundle(session.metadata.bundle),
        pass,
        referenceMatches: provider.refundReference === session.paymentReference,
        refundsAfter: provider.refunds,
        refused,
        rowAfter: await observedRowState(session.id),
      };
    };
    return await mapSequential(attempt)([1, 2, 3, 4]);
  }),
);
