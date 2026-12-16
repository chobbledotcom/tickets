/** The checkout composition checker's negative controls: one corrupted proof
 *  data set per failure mode. Each corruption throws when its victim fact is
 *  missing, and the facts are injectable so the tests can reach the throws. */

import {
  type CompositionFacts,
  checkoutCompositionData,
  compositionFacts,
} from "#scripts/verify-models/checkout-composition.ts";
import {
  corruptOneFact,
  type ModelDataSource,
} from "#scripts/verify-models/data.ts";

/** The two-discount order whose second pass the compounding corruption
 *  rewrites to read the reduced subtotal. */
const COMPOUND_TAG = "modifiers never compound";

/** The single-unit order whose discount the overshoot corruption inflates
 *  past the units it reduces. */
const OVERSHOOT_TAG = "a discount that exceeds the units";

/** The failure modes the checker must reject. */
export type Corruption = "compounding" | "overshooting discount" | "stale fee";

type NumberField<Row> = {
  [Field in keyof Row]: Row[Field] extends number ? Field : never;
}[keyof Row];

const corruptTable =
  <Key extends "orderFacts" | "passFacts">(
    table: Key,
    isVictim: (fact: CompositionFacts[Key][number]) => boolean,
    missingMessage: string,
    invalid: (fact: CompositionFacts[Key][number]) => boolean,
    invalidMessage: string,
    targetField: NumberField<CompositionFacts[Key][number]>,
    sourceField: NumberField<CompositionFacts[Key][number]>,
  ) =>
  (facts: CompositionFacts): CompositionFacts => ({
    ...facts,
    [table]: corruptOneFact<CompositionFacts[Key][number]>(
      facts[table],
      isVictim,
      missingMessage,
      (fact) => {
        if (invalid(fact)) throw new Error(invalidMessage);
        return { ...fact, [targetField]: fact[sourceField] };
      },
    ),
  });

const corruptions: Readonly<
  Record<Corruption, (facts: CompositionFacts) => CompositionFacts>
> = {
  compounding: corruptTable(
    "passFacts",
    (fact) => fact.orderTag === COMPOUND_TAG && fact.passIndex === 2,
    `The composition holds no second pass for "${COMPOUND_TAG}". There is no pass to corrupt.`,
    (fact) => fact.currentSubtotal === fact.origSubtotal,
    `The second "${COMPOUND_TAG}" pass reads no reduced subtotal. There is no compounding to corrupt.`,
    "scopedSubtotal",
    "currentSubtotal",
  ),
  "overshooting discount": corruptTable(
    "passFacts",
    (fact) => fact.orderTag === OVERSHOOT_TAG,
    `The composition holds no pass for "${OVERSHOOT_TAG}". There is no discount to corrupt.`,
    (fact) => fact.requested <= fact.currentSubtotal,
    `The "${OVERSHOOT_TAG}" discount does not exceed its units. There is no overshoot to corrupt.`,
    "removed",
    "requested",
  ),
  "stale fee": corruptTable(
    "orderFacts",
    (fact) => fact.orderTag === COMPOUND_TAG,
    `The composition holds no "${COMPOUND_TAG}" order. There is no fee basis to corrupt.`,
    (fact) => fact.baseLineTotal === fact.subtotal,
    `The "${COMPOUND_TAG}" fee basis equals the final subtotal. There is no stale basis to corrupt.`,
    "feeSubtotal",
    "baseLineTotal",
  ),
};

/** One corrupted proof-data set. The checker must report a counterexample
 *  for it, or the clean verdicts prove nothing. */
export const corruptCompositionData = async (
  corruption: Corruption,
  facts: CompositionFacts = compositionFacts(),
): Promise<string> => {
  const { orderFacts, passFacts, unitFacts } = corruptions[corruption](facts);
  return checkoutCompositionData(orderFacts, passFacts, unitFacts);
};

/** One negative-control data source for the given failure mode. */
const corruptDataFor =
  (corruption: Corruption): ModelDataSource =>
  () =>
    corruptCompositionData(corruption);

/** The data module with the second discount compounding on the first. */
export const compoundingDiscountData: ModelDataSource =
  corruptDataFor("compounding");

/** The data module with a discount that overshoots the units it reduces. */
export const overshootDiscountData: ModelDataSource = corruptDataFor(
  "overshooting discount",
);

/** The data module with a booking fee charged on a stale subtotal. */
export const staleFeeData: ModelDataSource = corruptDataFor("stale fee");
