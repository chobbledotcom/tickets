/** The database and the Stripe replies are local to each run. */
import { execute } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import { mapSequential } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import { withSubscriptionDb } from "./environment.ts";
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
      journeys: journey.journeys,
    };
  });

/** A database defect changes the posted VAT, not the invoice or the oracle. */
export const corruptRenewal = () =>
  withSubscriptionDb(async () => {
    await execute(
      sql`CREATE TRIGGER model_corrupt_renewal_vat AFTER INSERT ON transfers
       WHEN NEW.kind = 'vat'
       BEGIN UPDATE transfers SET amount = amount + 1 WHERE id = NEW.id; END`,
    );
    const sample = requireValue(RENEWAL_CASES[0], "No renewal to corrupt");
    return observeCase(sample, 0);
  });
