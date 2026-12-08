// effects: pure
/** What a refund came to. `withheld` means no money was sent and the reason has
 * already been reported at the volume it deserved. `pending` means the
 * provider accepted it but has not yet proved the money returned. */
export type RefundOutcome = "refunded" | "pending" | "withheld" | "failed";

type CandidateWithReferences = {
  readonly references: readonly unknown[];
};

/** Pack candidates into waves whose combined charge references stay within
 * `budget`, so each concurrently-processed wave issues at most ~`budget`
 * provider subrequests. A single candidate carrying more references than the
 * budget forms its own wave. Its references are chunked inside the attempt. */
export const packByReferenceCount =
  (budget: number) =>
  <TCandidate extends CandidateWithReferences>(
    candidates: readonly TCandidate[],
  ): TCandidate[][] => {
    const waves: { count: number; items: TCandidate[] }[] = [];
    for (const candidate of candidates) {
      const refs = candidate.references.length;
      const last = waves[waves.length - 1];
      if (!last || last.count + refs > budget) {
        // single-assignment-ignore: packs candidates into waves linearly in one pass
        waves.push({ count: refs, items: [candidate] });
      } else {
        // single-assignment-ignore: appends candidate to current wave without quadratic copies
        last.items.push(candidate);
        // single-assignment-ignore: updates current wave reference count in place
        last.count += refs;
      }
    }
    return waves.map((wave) => wave.items);
  };

/** Worst wins, so one bad reference is never hidden by a good one beside it. */
const OUTCOMES_WORST_FIRST = ["failed", "pending", "withheld"] as const;

/** Reduce a candidate's per-reference outcomes to a single outcome. */
export const combineRefundOutcomes = (
  outcomes: RefundOutcome[],
): RefundOutcome =>
  OUTCOMES_WORST_FIRST.find((worst) => outcomes.includes(worst)) ?? "refunded";
