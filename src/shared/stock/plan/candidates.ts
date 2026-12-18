// effects: pure
import { requireValue } from "#shared/required-value.ts";
import type { ActiveAllocationInterval } from "#shared/stock/allocations/rules.ts";
import {
  type AnalyzedBooking,
  freeQuantityOnWindow,
  type PlannerContext,
  usablePoolMembers,
} from "#shared/stock/plan/explain.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

export type PoolDecisionSlot = {
  readonly booking: AnalyzedBooking;
  readonly needed: number;
  readonly poolId: number;
};

const poolSize = (ctx: PlannerContext, slot: PoolDecisionSlot) =>
  ctx.membersByPool.get(slot.poolId)?.length ?? 0;

/** Prefer a smaller pool. An exact count of combinations can exceed the whole budget. */
const compareSlots = (
  ctx: PlannerContext,
  a: PoolDecisionSlot,
  b: PoolDecisionSlot,
) =>
  poolSize(ctx, a) - poolSize(ctx, b) ||
  a.booking.booking.window.startDay.localeCompare(
    b.booking.booking.window.startDay,
  ) ||
  a.booking.booking.listingAttendeeId - b.booking.booking.listingAttendeeId ||
  a.poolId - b.poolId;

/** Reserve one step per slot and one per member before the capacity checks. */
export const choosePoolSlot = (
  ctx: PlannerContext,
  slots: readonly PoolDecisionSlot[],
  budget: number,
) => {
  if (slots.length > budget) return null;
  const slot = slots.reduce((best, other) =>
    compareSlots(ctx, other, best) < 0 ? other : best,
  );
  const remaining = budget - slots.length - poolSize(ctx, slot);
  return remaining < 0 ? null : { remaining, slot };
};

type Member = {
  readonly itemId: number;
  readonly free: number;
  readonly supply: number;
  readonly next: Member | null;
};

type Selection = {
  readonly itemId: number;
  readonly quantity: number;
  readonly previous: Selection | null;
};

export type PoolChoice = {
  readonly bookingId: number;
  readonly member: Member;
  readonly needed: number;
  readonly selected: Selection | null;
  readonly take: number;
};

/** Each member carries the total supply from that member to the end of the pool. */
export const firstPoolChoice = (
  ctx: PlannerContext,
  slot: PoolDecisionSlot,
  tentative: ReadonlyMap<number, readonly ActiveAllocationInterval[]>,
): PoolChoice | null => {
  const { listingAttendeeId, window } = slot.booking.booking;
  const member = usablePoolMembers(ctx, slot.poolId).reduceRight<Member | null>(
    (next, item) => {
      const available = freeQuantityOnWindow(
        item,
        ctx.activeByItem.get(item.id) ?? [],
        tentative.get(item.id) ?? [],
        window,
        ctx.today,
      );
      if (available === 0) return next;
      const free =
        item.trackingMode === UNIT_TRACKING_MODE
          ? Math.min(UNIT_QUANTITY, available)
          : available;
      return {
        free,
        itemId: item.id,
        next,
        supply: free + (next?.supply ?? 0),
      };
    },
    null,
  );
  if (member === null || member.supply < slot.needed) return null;
  return {
    bookingId: listingAttendeeId,
    member,
    needed: slot.needed,
    selected: null,
    take: Math.min(slot.needed, member.free),
  };
};

function* selectedItems(selected: Selection | null) {
  // single-assignment-ignore: walk the immutable chain without a second array
  for (let item = selected; item !== null; item = item.previous) {
    yield [item.itemId, item.quantity] as const;
  }
}

/** Take less only if later members can cover the difference. */
export const expandPoolChoice = (choice: PoolChoice) => {
  const { member, needed, selected, take } = choice;
  const left = needed - take;
  const alternative =
    take > 0 && left < (member.next?.supply ?? 0)
      ? { ...choice, take: take - 1 }
      : null;
  const items =
    take === 0
      ? selected
      : { itemId: member.itemId, previous: selected, quantity: take };
  if (left === 0)
    return { alternative, items: selectedItems(items), next: null };
  const nextMember = requireValue(
    member.next,
    "Missing pool member for the remaining quantity",
  );
  const next: PoolChoice = {
    bookingId: choice.bookingId,
    member: nextMember,
    needed: left,
    selected: items,
    take: Math.min(left, nextMember.free),
  };
  return { alternative, next };
};
