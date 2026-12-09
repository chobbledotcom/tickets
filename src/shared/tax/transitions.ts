// effects: pure
import { sameOrder } from "#fp";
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

/** True when both lists hold the same charges in the same places. */
const sameCharges = (
  left: TaxAssessment["basis"]["charges"],
  right: readonly { gross: number }[],
): boolean =>
  sameOrder(
    left.map((charge) => charge.gross),
    right.map((charge) => charge.gross),
  );

/** An operator changes the booking's taxed charges: one charge to a new
 * amount, or one more charge at the end. The booking keeps its own policy, so
 * a later tax setting needs its own save. A charge is named by its position,
 * so a removed charge stays in its place as zero. */
export const setTaxCharges = (
  state: TaxState,
  charges: readonly { gross: number }[],
  expectedRevision: number,
): TaxTransition => {
  requireRevision(state, expectedRevision);
  if (state.kind === "refunded")
    throw new Error("A refunded booking keeps its tax.");
  const { basis, policy } = state.assessment;
  if (charges.length < basis.charges.length)
    throw new Error("A taxed charge keeps its place in the booking's tax.");
  return sameCharges(basis.charges, charges)
    ? unchangedTax(state)
    : reassessedTax(
        state,
        assessTax({ ...basis, charges: [...charges] }, policy),
      );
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
