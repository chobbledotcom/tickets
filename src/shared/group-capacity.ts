// effects: pure
/** Capacity facts for a parent listing and one of its children that share
 *  capped groups: what still fits in the pools the pair contends for. The
 *  exact combined search over a whole set of children lives in
 *  {@link #shared/capacity-fit.ts}. */

import { intersect } from "@std/collections/intersect";

/** Units of a shared capped group consumed by one parent+child order. The
 * parent line and its single required child line each take one spot in the
 * group they share (invariants I1, I7). Converts a shared group's remaining
 * spots into how many whole parent+child orders still fit. */
export const PARENT_CHILD_GROUP_UNITS = 2;

/** A group with no entry in this map does not constrain this fact. */
export const tightestGroupLimit = (
  groupIds: readonly number[],
  byGroup: ReadonlyMap<number, number>,
): number | undefined =>
  groupIds.reduce<number | undefined>((lowest, id) => {
    const limit = byGroup.get(id);
    return limit === undefined ? lowest : Math.min(lowest ?? limit, limit);
  }, undefined);

/**
 * The remaining spots of the capped group a parent and one of its children
 * share, or `undefined` when they share no capped group. Such a parent and
 * child take two group spots per order, so a caller must reason about the
 * combined demand, not each row alone.
 *
 * The value is the tightest SHARED group's remaining, never the child's
 * tightest group overall. A child that is also in a tighter unshared group
 * must not drag this down to an unrelated cap. Discovery and the booking-page
 * quantity ceiling both read it, so the two surfaces cannot disagree.
 */
export const sharedGroupRemaining = (
  parentGroupIds: readonly number[],
  childGroupIds: readonly number[],
  remainingByGroupId: ReadonlyMap<number, number>,
): number | undefined =>
  tightestGroupLimit(
    intersect(parentGroupIds, childGroupIds),
    remainingByGroupId,
  );

/**
 * The capacity a parent and one of its children share, as two separate facts:
 * - `staticCap` — `groups.max_attendees`, date-INDEPENDENT. Below
 *   {@link PARENT_CHILD_GROUP_UNITS} a parent+child order can never fit on any
 *   date, so a date-less surface can mark it sold out.
 * - `remaining` — free spots in the caller's context, `undefined` when it is
 *   not computable, such as a daily child with no submitted date.
 *
 * Both are `undefined` when the two share no capped group.
 */
export type SharedGroupCapacity = {
  staticCap: number | undefined;
  remaining: number | undefined;
};

/** The group ids each listing belongs to (listing id → group ids). A listing
 * absent from the map belongs to no group. */
export type GroupIdsByListingId = ReadonlyMap<number, number[]>;

/**
 * Build the {@link SharedGroupCapacity} for a parent/child pair. The two are
 * co-grouped when their group sets meet in at least one capped group.
 *
 * Both facts come from the SAME shared groups, and are the tightest value over
 * those — never the child's tightest group overall. That is what lets a
 * date-less surface reject a share too small to hold both, even when a daily
 * child's per-date remaining is unknown.
 */
export const sharedGroupCapacity = (
  parentGroupIds: readonly number[],
  childGroupIds: readonly number[],
  staticCapByGroupId: ReadonlyMap<number, number>,
  remainingByGroupId: ReadonlyMap<number, number>,
): SharedGroupCapacity => {
  const shared = intersect(parentGroupIds, childGroupIds);
  return {
    remaining: tightestGroupLimit(shared, remainingByGroupId),
    staticCap: tightestGroupLimit(shared, staticCapByGroupId),
  };
};
