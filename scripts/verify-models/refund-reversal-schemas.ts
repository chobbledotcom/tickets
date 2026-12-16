/* One valibot fact schema per fact record, with the TypeScript type and the
 * checker record type both derived from it. `tlaSchemaOf` maps each
 * valibot field to its checker type, so a schema change moves every consumer
 * at once. */

import * as v from "valibot";
import { tlaSchemaOf } from "#scripts/verify-models/data.ts";

/** The two plan evaluations one fixture feeds the checker: the first plan
 *  over the fixture ledger, and the replay plan over the ledger the first
 *  plan's refunds joined. */
/* jscpd:ignore-start -- static TLA fact Valibot schemas, not code */
export const RoundNamesSchema = v.picklist(["first", "replay"]);
export type RoundName = v.InferOutput<typeof RoundNamesSchema>;

export const ReversalFactSchema = v.object({
  group: v.string(),
  hasOperatorMoney: v.boolean(),
  hasProviderPayment: v.boolean(),
  paymentOnly: v.boolean(),
  reverses: v.boolean(),
  round: RoundNamesSchema,
  settled: v.boolean(),
});
export type ReversalFact = v.InferOutput<typeof ReversalFactSchema>;
export const reversalFields = tlaSchemaOf(ReversalFactSchema);

export const LegFactSchema = v.object({
  exactInverse: v.boolean(),
  group: v.string(),
  original: v.string(),
  round: RoundNamesSchema,
});
export type LegFact = v.InferOutput<typeof LegFactSchema>;
export const legFields = tlaSchemaOf(LegFactSchema);

export const ReferenceOutcomesSchema = v.picklist([
  "recorded",
  "review",
  "unrecorded",
]);

export const ReferenceFactSchema = v.object({
  outcome: ReferenceOutcomesSchema,
  reference: v.string(),
  round: RoundNamesSchema,
});
export type ReferenceFact = v.InferOutput<typeof ReferenceFactSchema>;
export const referenceFields = tlaSchemaOf(ReferenceFactSchema);

/** One (round, reference) pair the reference partition must cover. */
export const ExpectedReferenceSchema = v.object({
  reference: v.string(),
  round: RoundNamesSchema,
});
export type ExpectedReference = v.InferOutput<typeof ExpectedReferenceSchema>;
/* jscpd:ignore-end */
export const expectedReferenceFields = tlaSchemaOf(ExpectedReferenceSchema);

/** The fact sets one plan evaluation derives, plus the original-leg universe
 *  the leg facts pair against and the (round, reference) pairs the reference
 *  partition must cover. */
export type Facts = {
  readonly expected: readonly ExpectedReference[];
  readonly legs: readonly LegFact[];
  readonly originals: readonly string[];
  readonly references: readonly ReferenceFact[];
  readonly reversals: readonly ReversalFact[];
};
