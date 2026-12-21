// effects: pure
import type { ChildChoices } from "#booking/child-choices.ts";
import { formatAtomicError } from "#booking/form.ts";
import {
  childCanBeBooked,
  childDateOk,
  childPassesAllChecks,
  childSupportsDays,
  parentResolvedDuration,
  type TicketListing,
} from "#booking/model.ts";
import { nodesDeepestFirst } from "#booking/node-order.ts";
import type { OrderSpan } from "#booking/order-span.ts";
import type { BookingNode, BookingTree } from "#booking/tree.ts";
import type { ChildAllocation } from "#db/attendee-types.ts";
import type { Holiday } from "#db/holidays.ts";
import { compact, requiredMapValue, sumOf, uniqueBy } from "#fp";
import { t } from "#i18n";
import { mapMapValues } from "#shared/fp-records.ts";
import type { StandInName } from "#shared/package-privacy.ts";
import { validatePrice } from "#shared/validation/money.ts";

/**
 * The **unified fold** walks {@link BookingTree} to turn a submitted form into
 * listings, quantity and custom-price maps, and per-(child, parent)
 * allocations. Package members, group members, and standalone parents all fold
 * through the same code with node facets and tree field names. Pure and
 * DB-free: `foldSelectedChildren` builds the tree, resolves availability, and
 * fetches holidays before calling this walk.
 */

/** Order context the candidate child must be bookable against: inherited
 * duration, resolved date, active holidays. */
type ChildBookableCtx = {
  duration: number;
  date: string | null;
  holidays: Holiday[];
};

/** Checks if a child can be chosen before the final date check. */
export const childSelectableForSpan = (
  child: TicketListing,
  duration: number | null,
): boolean =>
  childPassesAllChecks(
    compact([
      childCanBeBooked,
      duration === null
        ? null
        : (c: TicketListing) => childSupportsDays(c, duration),
    ]),
  )(child);

/** Bookable now = selectable for the inherited span ({@link childSelectableForSpan})
 * and — when daily — the resolved date is within the child's own bookable start
 * dates for the inherited duration ({@link childDateOk}). A daily child's
 * date-capacity is enforced later by the folded `checkAvailability` (never clamped). */
const childIsBookable = (
  child: TicketListing,
  { duration, date, holidays }: ChildBookableCtx,
): boolean =>
  childSelectableForSpan(child, duration) &&
  childDateOk(date, holidays, duration)(child);

/** The order's listing set and quantity/custom-price maps, expanded with the
 * chosen children. Shared by the fold accumulator and the success result so the
 * two never drift apart. */
type FoldedOrder = {
  listings: TicketListing[];
  quantities: Map<number, number>;
  customPrices: Map<number, number>;
};

/** Accumulator threaded through the recursive fold: the {@link FoldedOrder} plus
 * the single customisable duration seen so far, used to reject mixed durations. */
type FoldState = FoldedOrder & {
  /** The one duration every customisable line must share, or null if none yet. */
  customisableDuration: number | null;
  allocations: ChildAllocation[];
};

/** The buyer can correct a choice, but cannot restore lost capacity. */
type FoldRefusal = { error: string; unavailable?: true };

export type FoldChildrenResult =
  | (FoldedOrder & {
      ok: true;
      hasCustomisable: boolean;
      /** The shared customisable duration, or the passed-in dayCount when no line
       * is customisable. Drives the folded order's `dayCount` so a fixed parent's
       * customisable child is priced for the inherited duration, not one day. */
      dayCount: number;
      allocations: ChildAllocation[];
    })
  | ({ ok: false } & FoldRefusal);

export type FoldBase = OrderSpan & {
  customPrices: Map<number, number>;
  /** Absent when the booking has no concealed package names. */
  nameFor?: StandInName;
};

type FoldableParent = { node: BookingNode; parentQty: number };

/** Select the first booked path for each parent that has children. A parent can
 * appear through overlapping packages and its standalone row, but its children
 * are chosen once against the parent's total quantity. */
const selectFoldableParents = (
  nodes: readonly BookingNode[],
  quantities: ReadonlyMap<number, number>,
): FoldableParent[] =>
  uniqueBy((node: BookingNode) => node.listingId)(
    nodes.filter(
      (node) =>
        (quantities.get(node.listingId) ?? 0) > 0 && node.children.length > 0,
    ),
  ).map((node) => ({
    node,
    parentQty: requiredMapValue(quantities, node.listingId),
  }));

/** A bookable child paired with the per-unit quantity chosen under one parent
 * (always > 0 — zero-quantity children are dropped). */
type ChildSelection = { child: TicketListing; qty: number };

/** One child's chosen quantity under this parent, or 0 when absent. */
const childQtyChoice = (
  parentId: number,
  childId: number,
  choices: ChildChoices,
): number => {
  const choice = choices.get(parentId)?.get(childId);
  return choice === undefined ? 0 : choice.quantity;
};

/** Whether the submitted choices name a child outside the parent's current
 * bookable set. Unknown, removed, closed, and sold-out child ids all fail. */
const hasUnavailableChildSelection = (
  parentId: number,
  bookableIds: ReadonlySet<number>,
  choices: ChildChoices,
): boolean => {
  const parentChoices = choices.get(parentId);
  if (parentChoices === undefined) return false;
  return [...parentChoices].some(
    ([childId, choice]) => choice.quantity > 0 && !bookableIds.has(childId),
  );
};

/** Resolve the per-unit child selection for one in-cart parent. Read each
 * bookable child's chosen quantity. Auto-assign the full parent quantity to a
 * sole bookable child when nothing was submitted. Require chosen quantities to
 * sum to the parent's quantity. Returns chosen children (qty > 0) or an error.
 *
 * Exported for direct unit/property testing of the per-parent selection algebra. */
export const resolveChildSelections = (
  parent: TicketListing,
  bookable: readonly TicketListing[],
  parentQty: number,
  choices: ChildChoices,
  name = parent.listing.name,
): ChildSelection[] | FoldRefusal => {
  const [soleChild] = bookable;
  if (!soleChild) {
    return {
      error: t("public.ticket.child_sold_out", { name }),
      unavailable: true,
    };
  }
  const parentId = parent.listing.id;
  const bookableIds = new Set(bookable.map((c) => c.listing.id));
  // Reject a positive quantity for a child not bookable under this parent.
  // This covers unknown ids, stranger listings, and siblings that sold out or
  // closed. Never silently swap in a still-bookable sibling.
  if (hasUnavailableChildSelection(parentId, bookableIds, choices)) {
    return { error: t("public.ticket.child_required", { name }) };
  }
  const selections = bookable
    .map((child) => ({
      child,
      qty: childQtyChoice(parentId, child.listing.id, choices),
    }))
    .filter(({ qty }) => qty > 0);
  const total = sumOf((selection: ChildSelection) => selection.qty)(selections);
  // Auto-select: nothing submitted for a sole bookable child fills the whole
  // parent quantity.
  if (total === 0 && bookable.length === 1) {
    return [{ child: soleChild, qty: parentQty }];
  }
  if (total < parentQty) {
    return {
      error: t("public.ticket.child_too_few", {
        count: parentQty - total,
        name,
      }),
    };
  }
  if (total > parentQty) {
    return {
      error: t("public.ticket.child_too_many", {
        count: total - parentQty,
        name,
      }),
    };
  }
  return selections;
};

/** Read and validate a chosen child's pay-more price (`can_pay_more`). Returns
 * the price (undefined when fixed-price) or an error. */
const childCustomPrice = (
  parentId: number,
  child: TicketListing,
  choices: ChildChoices,
  name: string,
): number | { error: string } | undefined => {
  if (!child.listing.canPayMore) return;
  const priceRaw = choices.get(parentId)?.get(child.listing.id)?.priceRaw;
  const result = validatePrice(
    priceRaw === undefined ? "" : priceRaw,
    child.listing.unitPrice,
    child.listing.maxPrice,
  );
  if (!result.ok) return { error: `${name}: ${result.error}` };
  return result.price;
};

/** Record a customisable line's duration into the order's shared duration.
 * Reject a second distinct value because CheckoutIntent dayCount cannot
 * represent two. Shared by the page's own customisable lines and folded
 * customisable children. Returns null on success or the mixed-duration error. */
const recordDuration = (state: FoldState, duration: number): string | null => {
  if (
    state.customisableDuration !== null &&
    state.customisableDuration !== duration
  ) {
    return t("public.ticket.mixed_durations");
  }
  // single-assignment-ignore: records shared duration in fold accumulator
  state.customisableDuration = duration;
  return null;
};

/** Fold one chosen child into the accumulator at its per-unit `childQty`. Sum
 * that quantity across parents, reconcile customisable duration and pay-more
 * price, and check the sum against the child's max-purchasable cap (reject,
 * never clamp). Records a per-(child, parent) allocation so
 * `expandChildAllocations` creates one `listing_attendees` row per allocation
 * instead of one summed row. Returns null on success or an error message.
 *
 * @param parentId - The id of the parent listing that required this child choice.
 *
 * Exported for direct unit/property testing of the summing/capacity rule. */
export const foldChild = (
  state: FoldState,
  child: TicketListing,
  childQty: number,
  duration: number,
  parentId: number,
  price: number | undefined,
  name = child.listing.name,
): FoldRefusal | null => {
  const childId = child.listing.id;
  const summed = (state.quantities.get(childId) ?? 0) + childQty;
  // A daily child's `maxPurchasable` is the date-less aggregate cap, which is 0
  // once the child fills on any single date. It must not gate bookings on other
  // dates with capacity. Folded `checkAvailability` enforces the per-date cap
  // (reject, never clamp). A standard child's cap is cumulative and
  // date-independent, so it stays authoritative here.
  if (child.listing.listingType !== "daily" && summed > child.maxPurchasable) {
    return {
      error: formatAtomicError("capacity_exceeded", name),
      unavailable: true,
    };
  }
  if (child.listing.customisableDays) {
    const durationError = recordDuration(state, duration);
    if (durationError) return { error: durationError };
  }
  if (price !== undefined) {
    const existing = state.customPrices.get(childId);
    if (existing !== undefined && existing !== price) {
      return { error: t("public.ticket.child_price_mismatch", { name }) };
    }
    // single-assignment-ignore: records child price in fold accumulator
    state.customPrices.set(childId, price);
  }
  // single-assignment-ignore: records summed quantity in fold accumulator
  state.quantities.set(childId, summed);
  if (!state.listings.some((e) => e.listing.id === childId)) {
    // single-assignment-ignore: appends child listing to fold accumulator
    state.listings.push(child);
  }
  // single-assignment-ignore: appends child allocation to fold accumulator
  state.allocations.push({ childId, parentId, qty: childQty });
  return null;
};

/** The listing a tree node resolved to. Every node comes from the same
 * resolved context, so a missing key is a bug. */
const resolvedNode = (
  resolved: ReadonlyMap<string, TicketListing>,
  node: BookingNode,
): TicketListing => requiredMapValue(resolved, node.nodeKey);

const foldParentNode = (
  state: FoldState,
  node: BookingNode,
  parent: TicketListing,
  parentQty: number,
  resolved: ReadonlyMap<string, TicketListing>,
  choices: ChildChoices,
  dayCount: number,
  date: string | null,
  holidays: Holiday[],
  nameFor: StandInName | undefined,
): FoldRefusal | null => {
  const duration = parentResolvedDuration(parent.listing, dayCount);
  // Every child node was built from the same resolved context, so its key is
  // always present in `resolved` (non-null by construction).
  const bookable = node.children
    .map((childNode) => resolvedNode(resolved, childNode))
    .filter((child) => childIsBookable(child, { date, duration, holidays }));
  const selections = resolveChildSelections(
    parent,
    bookable,
    parentQty,
    choices,
    nameFor?.(parent.listing.id),
  );
  if ("error" in selections) return selections;
  for (const { child, qty } of selections) {
    const name =
      nameFor?.(child.listing.id, [
        parent.listing.id,
        ...state.allocations
          .filter((allocation) => allocation.childId === child.listing.id)
          .map((allocation) => allocation.parentId),
      ]) ?? child.listing.name;
    const price = childCustomPrice(parent.listing.id, child, choices, name);
    if (price && typeof price === "object") return price;
    const error = foldChild(
      state,
      child,
      qty,
      duration,
      parent.listing.id,
      price,
      name,
    );
    if (error) return error;
  }
  return null;
};

/** Map every node's key to its availability-resolved {@link TicketListing}.
 * That carries `isClosed`, `isSoldOut`, and group-clamped `maxPurchasable`,
 * which the node deliberately omits. Top-level nodes resolve from page
 * listings. Child nodes resolve from their parent's hydrated children, keyed by
 * `nodeKey` so the same child under two parents stays distinct. Every node
 * comes from this context, so its listing is always present. The caller builds
 * this once for {@link foldBookingTree}. */
export const resolvedByNodeKey = (
  topLevel: readonly TicketListing[],
  childrenByParentId: ReadonlyMap<number, readonly TicketListing[]>,
  tree: BookingTree,
): Map<string, TicketListing> => {
  const topById = new Map(topLevel.map((e) => [e.listing.id, e]));
  const childByParent = mapMapValues(
    childrenByParentId,
    (children) => new Map(children.map((c) => [c.listing.id, c])),
  );
  // Each nodeKey is unique, so any full walk reaches them all — order is moot.
  return new Map(
    nodesDeepestFirst(tree).map((node) => [
      node.nodeKey,
      node.edgeRef.kind === "parent_child"
        ? requiredMapValue(
            requiredMapValue(childByParent, node.edgeRef.parentId),
            node.listingId,
          )
        : requiredMapValue(topById, node.listingId),
    ]),
  );
};

/**
 * Package members, group members, and standalone parents all take the same
 * path. Every downstream per-listing path sees a folded child as an ordinary
 * line.
 *
 * A parent with no bookable child is rejected as sold out. Child fields under a
 * zero-quantity parent are ignored, not read.
 *
 * Pure: the caller resolves availability and fetches `holidays`, so the same
 * tree always folds the same way.
 */
export const foldBookingTree = (
  tree: BookingTree,
  resolved: ReadonlyMap<string, TicketListing>,
  choices: ChildChoices,
  base: FoldBase,
  holidays: Holiday[],
): FoldChildrenResult => {
  const state: FoldState = {
    allocations: [],
    // The page's customisable lines all share the submitted `day_count`, so
    // seed the shared duration with it. A folded customisable child with a
    // different inherited duration is rejected.
    customisableDuration: base.hasCustomisable ? base.dayCount : null,
    customPrices: new Map(base.customPrices),
    // Every tree node was built from the same resolved context, so its key is
    // always present in `resolved` (non-null by construction). A listing booked
    // through several paths has one node per path — keep it once here.
    listings: uniqueBy((info: TicketListing) => info.listing.id)(
      tree.nodes.map((node) => resolvedNode(resolved, node)),
    ),
    quantities: new Map(base.quantities),
  };

  for (const { node, parentQty } of selectFoldableParents(
    tree.nodes,
    base.quantities,
  )) {
    const error = foldParentNode(
      state,
      node,
      resolvedNode(resolved, node),
      parentQty,
      resolved,
      choices,
      base.dayCount,
      base.date,
      holidays,
      base.nameFor,
    );
    if (error) return { ...error, ok: false };
  }

  return {
    allocations: state.allocations,
    customPrices: state.customPrices,
    dayCount: state.customisableDuration ?? base.dayCount,
    hasCustomisable:
      base.hasCustomisable || state.customisableDuration !== null,
    listings: state.listings,
    ok: true,
    quantities: state.quantities,
  };
};
