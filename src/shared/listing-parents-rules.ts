// effects: pure
/**
 * Pure compatibility rules for a single parent→child listing edge, shared by the
 * admin edge editor and the listing-save re-validation.
 *
 * A child inherits its parent's date and duration controls. An edge is valid
 * only when neither side is a renewal tier or a built-site plan (both sell
 * alone). A daily child must sit under a daily parent, and the child's span
 * must match the inherited duration. Structural nesting checks (a child that is
 * also a parent) live with the editor, since a field edit cannot create them.
 */

import { t } from "#i18n";
import { firstReason, type Reason, reason } from "#shared/reasons.ts";
import {
  availableDayCounts,
  clampDurationDays,
  type DayPricedListing,
  dayPriceFor,
} from "#types";

/** The listing fields an edge-compatibility check reasons about. */
export type EdgeListing = DayPricedListing & {
  id: number;
  name: string;
  listingType: string;
  monthsPerUnit: number;
  /** Whether the listing assigns a built site on booking — such a listing is
   *  sold on its own, so it can join no parent/child relation either. */
  assignBuiltSite: boolean;
  /** The smallest purchasable quantity. A child's quantity is a share of its
   *  parent's, so only 1 can hold on a child. */
  minQuantity: number;
};

/** One directed parent-to-child listing relationship. */
export type ParentChildEdge = { childId: number; parentId: number };

/** Explain that a child hides an opt-in add-on reachable only through it. */
export const childAddOnError = (addOn: string, name: string): string =>
  t("listings_table.children_err_child_addon", { addon: addOn, name });

/** A fixed-duration parent's single resolved booking span (days): its own
 * `duration_days` for a daily listing, otherwise 1. Only meaningful for a
 * non-`customisable_days` parent (a customisable parent has a *range*, via
 * {@link availableDayCounts}). */
const parentFixedDuration = (parent: EdgeListing): number =>
  parent.listingType === "daily" ? clampDurationDays(parent.durationDays) : 1;

/**
 * Whether `child`'s booking span matches the duration it inherits from
 * `parent`. Only children that inherit a span need to agree:
 *
 * - Plain standard child: folds as `date: null`, inherits nothing, fits any
 *   parent.
 * - Customisable child: must price the inherited span (overlap a customisable
 *   parent's range, or price a fixed parent's span).
 * - Daily child: takes the parent's date and span. Its `duration_days` must
 *   match a fixed parent's span or fall in a customisable parent's range.
 */
export const durationsCompatible = (
  parent: EdgeListing,
  child: EdgeListing,
): boolean => {
  if (child.customisableDays) {
    if (parent.customisableDays) {
      const childCounts = new Set(availableDayCounts(child));
      return availableDayCounts(parent).some((days) => childCounts.has(days));
    }
    return dayPriceFor(child, parentFixedDuration(parent)) !== null;
  }
  if (child.listingType !== "daily") return true;
  const childDuration = clampDurationDays(child.durationDays);
  return parent.customisableDays
    ? availableDayCounts(parent).includes(childDuration)
    : childDuration === parentFixedDuration(parent);
};

/** The operator-facing description of one listing's booking lengths: the day
 *  counts a customisable listing prices, or the one span a fixed listing
 *  sells. Pure. */
const describedDayCounts = (counts: readonly number[]): string => {
  const sorted = [...counts].toSorted((a, b) => a - b);
  const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);
  if (sorted.length <= 1) return sorted[0] === undefined ? "" : days(sorted[0]);
  return `${sorted.slice(0, -1).join(", ")} or ${days(sorted[sorted.length - 1]!)}`;
};

/** A parent/child rule as a {@link Reason} over the pairing. */
type EdgeReason = Reason<[parent: EdgeListing, child: EdgeListing]>;

/** An edge rule whose message names either the parent or the child. */
const namedReason = (
  who: "child" | "parent",
  messageKey: string,
  blocks: (parent: EdgeListing, child: EdgeListing) => boolean,
): EdgeReason =>
  reason(blocks, (parent, child) =>
    t(`listings_table.${messageKey}`, {
      name: (who === "parent" ? parent : child).name,
    }),
  );

/** The lengths a listing sells, for operator-facing descriptions. A
 *  customisable listing prices its priced day counts. A fixed listing sells
 *  one resolved span. */
const offeredLengths = (listing: EdgeListing): string =>
  listing.customisableDays
    ? describedDayCounts(availableDayCounts(listing))
    : describedDayCounts([parentFixedDuration(listing)]);

/** Every parent→child field rule as data, most fundamental first. The order is
 *  the precedence: the first broken rule decides the error, so a pairing that
 *  breaks several reports the deepest one. A renewal tier cannot be a parent or
 *  a child. A built-site plan cannot be a parent or a child. A daily child
 *  needs a daily parent, and the child's span must match the inherited one.
 *  Adding a rule takes one entry in its slot, never another `if` arm. The
 *  duration rule builds its message inline to name the exact clash. */
const EDGE_ERROR_RULES: readonly EdgeReason[] = [
  namedReason(
    "parent",
    "children_err_parent_renewal",
    (parent) => parent.monthsPerUnit > 0,
  ),
  namedReason(
    "child",
    "children_err_child_renewal",
    (_parent, child) => child.monthsPerUnit > 0,
  ),
  namedReason(
    "parent",
    "children_err_parent_site_plan",
    (parent) => parent.assignBuiltSite,
  ),
  namedReason(
    "child",
    "children_err_child_site_plan",
    (_parent, child) => child.assignBuiltSite,
  ),
  namedReason(
    "child",
    "children_err_child_daily",
    (parent, child) =>
      child.listingType === "daily" && parent.listingType !== "daily",
  ),
  reason(
    (parent, child) => !durationsCompatible(parent, child),
    (parent, child) =>
      t("listings_table.children_err_child_duration", {
        name: child.name,
        offered: offeredLengths(parent),
        priced: offeredLengths(child),
      }),
  ),
  namedReason(
    "child",
    "children_err_child_min_quantity",
    (_parent, child) => child.minQuantity > 1,
  ),
];

/**
 * The user-facing error for a parent→child edge with incompatible fields, or
 * null when allowed. Returns the first broken {@link EDGE_ERROR_RULES} entry.
 * Field-only: structural nesting is checked separately by the editor.
 */
export const edgeFieldError: EdgeReason = firstReason(EDGE_ERROR_RULES);

/** Whether a resolved listing scope is reachable from a page's listing ids.
 * A whole-order scope (null) is always reachable. A listing set must share an
 * id. Shared by the add-on listing and the child-reachability hard block. */
export const scopeReachesPage = (
  scope: number[] | null,
  pageIds: Set<number>,
): boolean => scope === null || scope.some((id) => pageIds.has(id));

/**
 * The single reachability test shared by both child-scoped-add-on hard blocks,
 * so the edge save and the modifier save can never diverge.
 *
 * An opt-in add-on is unreachable when its scope names a suppressed child and
 * matches no loading page. A whole-order scope (`null`) is reachable
 * everywhere.
 *
 * Callers define "reachable" from their own side, which is why the two id sets
 * are parameters rather than derived here.
 */
export const scopeIsChildDeadEnd = (
  scope: number[] | null,
  suppressed: Set<number>,
  reachable: Set<number>,
): boolean => {
  if (scope === null) return false;
  return (
    scope.some((id) => suppressed.has(id)) &&
    !scopeReachesPage(scope, reachable)
  );
};
