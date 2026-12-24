import { runDatabasePruning } from "#db/prune.ts";
import { mapSequential, once } from "#fp";
import type { TlaFact } from "#scripts/verify-models/compiler/data.ts";
import { refundReadback } from "#scripts/verify-models/fixtures/checkout.ts";
import { moveClockTo } from "#scripts/verify-models/fixtures/db.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import {
  deletedSubscriptionSession,
  observedRowState,
  settleSubscriptionCallback,
  withSealedCheckout,
} from "./checkout.ts";
import {
  deliverySource,
  hasLostOrderAlarm,
  storedBundle,
} from "./deliveries.ts";
import { STRIPE_CLEANUP_AGE } from "./retention.ts";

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
  withSealedCheckout(async (probe, clock) => {
    const createdAt = clock.now;
    const session = await deletedSubscriptionSession();
    clock.tick(2 * DAY_MS);
    const attempt = async (
      pass: number,
    ): Promise<TlaFact<typeof refundFields>> => {
      if (pass === 2) {
        moveClockTo(clock, createdAt + STRIPE_CLEANUP_AGE);
        await runDatabasePruning();
      }
      const age = clock.now - createdAt;
      const source = await deliverySource(session, probe);
      const refused = pass <= 2;
      const answer = await settleSubscriptionCallback(session, probe, refused);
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
