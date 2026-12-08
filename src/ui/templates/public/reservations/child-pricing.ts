// effects: pure
/** Pure child capacity and pricing helpers. They compute a parent's effective
 * max with its children, owed child questions, per-child prices, and parent
 * capacity reserves. Per-child prices cover fixed, inherited, and "from"
 * values under a customisable parent. Callers fetch. This module computes. */

import {
  childCanBeBooked,
  childDaysFromParent,
  type TicketListing,
} from "#booking/model.ts";
import {
  pageCombinedChildCapacity,
  rowTicketLimit,
} from "#booking/package-cap.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { filter, flatMap, mapNotNullish, pipe, reduce } from "#fp";
import { t } from "#i18n";
import { formatCurrency } from "#shared/currency.ts";
import { availableDayCounts, dayPriceFor, type ListingWithCount } from "#types";
import { answerableQuestion } from "./questions.tsx";
import type { ChildRenderCtx } from "./types.ts";

/** Max parent tickets after checking the children it must book too. */
export const childLimitedMax = (
  info: TicketListing,
  childCtx: ChildRenderCtx | undefined,
): number => {
  if (!childCtx) return info.maxPurchasable;
  const limit = rowTicketLimit(
    info,
    childCtx.children.get(info.listing.id) ?? [],
    childCtx,
  );
  // Hold back child tickets the parent selector can already spend.
  const reserved = childCtx.foldReserveByChildId.get(info.listing.id) ?? 0;
  return Math.max(0, limit - reserved);
};

/** The questions assigned to a child listing, in page order, that have not yet
 * been rendered on the page (deduped across siblings/parent via `rendered`). */
export const childQuestionsToRender = (
  childId: number,
  ctx: ChildRenderCtx,
): QuestionWithAnswers[] =>
  ctx.questions.filter((q) => {
    if (ctx.rendered.has(q.id) || !answerableQuestion(q)) return false;
    const ids = ctx.questionListingMap?.get(q.id);
    // No listing map means apply to every selected listing (assign_all).
    // Otherwise apply only when this child is among its listings.
    return !ids || ids.includes(childId);
  });

/** The duration a customisable child inherits at no-JS render. Returns null
 * when the parent is also customisable, because the buyer did not choose a
 * day count yet. Specialises {@link childDaysFromParent}: customisable →
 * null, standard → 1. */
const parentRenderDuration = (parent: ListingWithCount): number | null =>
  childDaysFromParent<number | null>(parent, null, 1);

/** The "from" price for a customisable child under a customisable parent.
 * Uses the minimum child day price over spans both listings support. Using
 * the child's own lowest span ignores the parent's range and advertises a
 * lower price than checkout charges. Returns null when spans do not overlap
 * so the label is omitted. */
const childFromPrice = (
  child: ListingWithCount,
  parent: ListingWithCount,
): number | null => {
  const childSpans = new Set(availableDayCounts(child));
  const prices = pipe(
    filter((n: number) => childSpans.has(n)),
    mapNotNullish((n) => dayPriceFor(child, n)),
  )(availableDayCounts(parent));
  return prices.length === 0 ? null : Math.min(...prices);
};

/** The numeric price shown for a child under a parent, in minor units.
 * Returns null when the child has no price for the inherited or overlapping
 * span. Customisable children use their inherited duration price rather than
 * `unit_price`, which is 0 on free-input listings. Under a fixed parent this
 * is the inherited day price, and under a customisable parent it is the
 * minimum shared day price. Fixed-price children return `unit_price`. Both
 * the label below and the "all free" check read this. */
export const childPriceMinor = (
  child: ListingWithCount,
  parent: ListingWithCount,
): number | null => {
  if (!child.customisableDays) return child.unitPrice;
  const duration = parentRenderDuration(parent);
  // Customisable parent, no single duration yet: price by the cheapest span the
  // parent can actually offer (parent∩child counts).
  // A fixed-duration parent prices the child at the inherited duration.
  // `dayPriceFor` returns null for an out-of-range span (admin blocks unpriced
  // inherited spans).
  return duration === null
    ? childFromPrice(child, parent)
    : dayPriceFor(child, duration);
};

/** Price label shown in a child option: `(£X)` for fixed or inherited prices,
 * or `from £X` under a customisable parent. Omitted when unpriced, or when
 * `showZero` is false and the price is £0. The block hides all prices when
 * every bookable child is free, so solo and all-free selectors drop "(£0)".
 * One paid sibling keeps all prices (including £0) for comparison. */
export const childPriceLabel = (
  child: ListingWithCount,
  parent: ListingWithCount,
  showZero = true,
): string => {
  const price = childPriceMinor(child, parent);
  if (price === null) return "";
  if (price === 0 && !showZero) return "";
  // A customisable child under a customisable parent (no single duration yet)
  // advertises "from <min day price>". Every other case shows the fixed price.
  if (child.customisableDays && parentRenderDuration(parent) === null) {
    return t("public.ticket.child_from_price", {
      price: formatCurrency(price),
    });
  }
  return `(${formatCurrency(price)})`;
};

/** For every child that a PAGE parent folds, the capacity to reserve from that
 * child's own standalone row: the sum of each such parent's own `maxPurchasable`.
 * A parent books at most that many units, each folding at most one unit of this
 * child. Holding back the sum guarantees the standalone row plus the parents'
 * folds can never exceed the child's capacity. Only parents present on the page
 * (they render a selector) reserve. A child with no page parent maps to nothing.
 * A parent whose minimum exceeds what its children can together serve can never
 * fold a booking. It reserves nothing, so its phantom demand cannot zero out a
 * `bookable_alone` child's row. */
export const foldReserveByChildId = (
  listings: TicketListing[],
  childrenByParentId: Map<number, TicketListing[]>,
  groupIdsByListingId: ReadonlyMap<number, number[]>,
  groupRemainingByGroupId: ReadonlyMap<number, number>,
): Map<number, number> => {
  const page = { groupIdsByListingId, groupRemainingByGroupId };
  // Each parent contributes one (childId, reserve) pair per child it folds.
  // Summing those pairs gives the total to hold back per child. A child the
  // booking refuses serves no fold, so it neither counts toward the parent's
  // capacity nor holds a reserve.
  const reserves = flatMap((parent: TicketListing) => {
    const children = (childrenByParentId.get(parent.listing.id) ?? []).filter(
      childCanBeBooked,
    );
    const combined = pageCombinedChildCapacity(parent, children, page);
    const foldable =
      combined >= parent.listing.minQuantity ? parent.maxPurchasable : 0;
    return children.map((child) => [child.listing.id, foldable] as const);
  })(listings);
  return reduce(
    (acc, [childId, reserve]: readonly [number, number]) =>
      acc.set(childId, (acc.get(childId) ?? 0) + reserve),
    new Map<number, number>(),
  )(reserves);
};
