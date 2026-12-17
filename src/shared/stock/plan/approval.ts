// effects: pure
/** Only the complete group that staff saw can supply a reservation batch. */

import { requiredMapValue } from "#fp";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { diffPlanReviewFacts } from "#shared/stock/plan/decision.ts";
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

export type ApprovalScope = Omit<ApproveStockPlanCommand, "bookingIds"> & {
  readonly targetIds: readonly [number, ...number[]];
};

/** The review supplies the discovery seed. The public list must name each
 *  reviewed order once, and every order needs one or more picks. */
export const approvalScope = ({
  bookingIds,
  idempotencyKey,
  review,
  picks,
}: ApproveStockPlanCommand): ApprovalScope | null => {
  const [seed, ...others] = review.bookings;
  if (!seed) return null;
  const targetIds = [
    seed.listingAttendeeId,
    ...others.map((row) => row.listingAttendeeId),
  ] as const;
  const listed = new Set(bookingIds);
  const picked = new Set(picks.map((row) => row.listingAttendeeId));
  if (
    listed.size !== bookingIds.length ||
    listed.size !== targetIds.length ||
    picked.size !== targetIds.length ||
    new Set(targetIds).size !== targetIds.length ||
    !targetIds.every((id) => listed.has(id) && picked.has(id))
  ) {
    return null;
  }
  return { idempotencyKey, picks, review, targetIds };
};

export const matchesPlanReplay = (
  command: ApproveStockPlanCommand,
  prior: readonly ProposedPick[],
): boolean =>
  approvalScope(command) !== null && canonicalPicksEqual(prior, command.picks);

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
  command: ApprovalScope | null,
  input: PlanSnapshotInput,
): Result<VerifiedPlan, ApprovalRefusal> => {
  if (command === null) return invalidPlan();
  const [seedId] = command.targetIds;
  const checked = readKitQuantity(() => {
    const bookings = liveGroup(input, seedId);
    const group = { ...input, bookings };
    const diffs = diffPlanReviewFacts(
      command.review,
      buildGroupReviewFacts(group),
      command.picks,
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
