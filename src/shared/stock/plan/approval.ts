// effects: pure
/** Only the complete group that staff saw can supply a reservation batch. */

import { fieldById, requiredMapValue } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  createPlannerContext,
  outstandingGroups,
} from "#shared/stock/plan/groups.ts";
import {
  type ApproveStockPlanCommand,
  type PlanBooking,
  type PlanChangeDiff,
  type ProposedPick,
  sortProposedPicks,
} from "#shared/stock/plan/result.ts";
import {
  buildGroupReviewFacts,
  canonicalPicksEqual,
  diffPlanReviewFacts,
} from "#shared/stock/plan/review.ts";
import {
  groupByBooking,
  indexByBookingId,
  type PlanSnapshotInput,
  verifyGroupPlan,
} from "#shared/stock/plan/verify.ts";

export type ApprovalRefusal =
  | { readonly code: "invalid_plan" }
  | {
      readonly code: "plan_changed";
      readonly diffs: readonly PlanChangeDiff[];
    };

export type VerifiedPlan = {
  readonly bookings: readonly PlanBooking[];
  readonly idempotencyKey: string;
  readonly sortedPicks: readonly ProposedPick[];
};

/** Every outstanding line needs at least one pick. A line can need several. */
const completeScope = ({
  bookingIds,
  review,
  picks,
}: ApproveStockPlanCommand) => {
  const reviewed = new Set(review.bookings.map((b) => b.listingAttendeeId));
  const picked = new Set(picks.map((p) => p.listingAttendeeId));
  return (
    reviewed.size === review.bookings.length &&
    reviewed.size === bookingIds.length &&
    reviewed.size === picked.size &&
    new Set(bookingIds).size === bookingIds.length &&
    bookingIds.every((id) => reviewed.has(id) && picked.has(id))
  );
};

/** Validate scope completeness and return target booking IDs starting with the
 *  review's seed booking so discovery and approval expand the same root. */
export const approvalTargetIds = (
  command: ApproveStockPlanCommand,
): readonly [number, ...number[]] | null => {
  const [seed] = command.review.bookings;
  if (!seed || !completeScope(command)) return null;
  return [
    seed.listingAttendeeId,
    ...command.bookingIds.filter((id) => id !== seed.listingAttendeeId),
  ];
};

export const matchesPlanReplay = (
  command: ApproveStockPlanCommand,
  prior: readonly ProposedPick[],
): boolean =>
  completeScope(command) && canonicalPicksEqual(prior, command.picks);

const liveGroup = (input: PlanSnapshotInput, seed: number) => {
  const ctx = createPlannerContext(input, 0);
  const component = outstandingGroups(ctx, input.bookings).find((rows) =>
    rows.some((row) => row.booking.listingAttendeeId === seed),
  );
  // A deleted, refunded or fully assigned seed no longer has a proposal.
  return component ? component.map((row) => row.booking) : [];
};

const invalidPlan = () =>
  errorResult<ApprovalRefusal>({ code: "invalid_plan" });

export const decidePlanApproval = (
  command: ApproveStockPlanCommand,
  input: PlanSnapshotInput,
): Result<VerifiedPlan, ApprovalRefusal> => {
  const targets = approvalTargetIds(command);
  if (targets === null) return invalidPlan();
  const [seedId] = targets;
  const checked = readKitQuantity(() => {
    const bookings = liveGroup(input, seedId);
    const group = { ...input, bookings };
    const diffs = diffPlanReviewFacts(
      command.review,
      buildGroupReviewFacts(group),
      fieldById("sku")(input.catalog.items),
    );
    if (diffs.length > 0) {
      return errorResult<ApprovalRefusal>({ code: "plan_changed", diffs });
    }
    const verified = verifyGroupPlan({ ...group, picks: command.picks });
    if (!verified.ok) return invalidPlan();
    return okResult({
      bookings,
      idempotencyKey: command.idempotencyKey,
      sortedPicks: sortProposedPicks(command.picks),
    });
  });
  return checked instanceof KitQuantityOverflow ? invalidPlan() : checked;
};

export const approvalActivities = (
  plan: VerifiedPlan,
  names: ReadonlyMap<number, string>,
) => {
  const byBooking = indexByBookingId(plan.bookings);
  return Array.from(groupByBooking(plan.sortedPicks), ([id, picks]) => {
    const booking = requiredMapValue(byBooking, id);
    const name = requiredMapValue(names, booking.listingId);
    const count =
      picks.length === 1 ? "1 assignment" : `${picks.length} assignments`;
    return {
      attendeeId: booking.attendeeId,
      listing: booking.listingId,
      message: `Approved warehouse plan (${count}) on '${name}'`,
    };
  });
};
