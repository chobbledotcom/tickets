// effects: pure
import { assessTax } from "#shared/tax/assessment.ts";
import type { TaxAssessment, TaxPolicy } from "#shared/tax/types.ts";

/** The two states of a booking's tax assessment. */
export const TAX_STATE_KINDS = ["active", "refunded"] as const;

type TaxStateKind = (typeof TAX_STATE_KINDS)[number];

export type TaxState = {
  kind: TaxStateKind;
  revision: number;
  assessment: TaxAssessment;
};
export type TaxTransition = {
  kind: "unchanged" | "reassessed";
  before: TaxState;
  after: TaxState;
};

export const sameTaxPolicy = (left: TaxPolicy, right: TaxPolicy): boolean =>
  left.mode === right.mode &&
  (left.mode === "none" ||
    (right.mode !== "none" && left.rateBasisPoints === right.rateBasisPoints));

/** Refuse a change made against an older revision. */
const requireRevision = (state: TaxState, expectedRevision: number): void => {
  if (state.revision !== expectedRevision)
    throw new Error("The booking tax assessment changed. Reload the attendee.");
};

/** The transition that keeps the state as it is. */
const unchangedTax = (state: TaxState): TaxTransition => ({
  after: state,
  before: state,
  kind: "unchanged",
});

/** The transition to a new active assessment at the next revision. */
const reassessedTax = (
  state: TaxState,
  assessment: TaxAssessment,
): TaxTransition => ({
  after: { assessment, kind: "active", revision: state.revision + 1 },
  before: state,
  kind: "reassessed",
});

/** A save uses the original listed basis, never the last tax-adjusted income. */
export const reassessTax = (
  state: TaxState,
  policy: TaxPolicy,
  expectedRevision: number,
): TaxTransition => {
  requireRevision(state, expectedRevision);
  return state.kind === "refunded" ||
    sameTaxPolicy(state.assessment.policy, policy)
    ? unchangedTax(state)
    : reassessedTax(state, assessTax(state.assessment.basis, policy));
};

/** An operator sets one taxed charge to a new amount. The booking keeps its
 * own policy, so a later tax setting needs its own save. A removed charge stays
 * in its place as zero, because a charge is named by its position. */
export const reviseTaxCharge = (
  state: TaxState,
  index: number,
  gross: number,
  expectedRevision: number,
): TaxTransition => {
  requireRevision(state, expectedRevision);
  if (state.kind === "refunded")
    throw new Error("A refunded booking keeps its tax.");
  const { basis, policy } = state.assessment;
  const current = basis.charges[index];
  if (current === undefined)
    throw new Error(`The booking holds no taxed charge ${index}.`);
  if (current.gross === gross) return unchangedTax(state);
  const charges = basis.charges.map((charge, at) =>
    at === index ? { gross } : charge,
  );
  return reassessedTax(state, assessTax({ ...basis, charges }, policy));
};

/** A completed refund closes the assessment without a new price calculation. */
export const refundTax = (
  state: TaxState,
  expectedRevision: number,
): TaxState => {
  if (state.revision !== expectedRevision)
    throw new Error("The booking tax assessment changed. Reload the refund.");
  return state.kind === "refunded"
    ? state
    : { ...state, kind: "refunded", revision: state.revision + 1 };
};
