// effects: pure
/** Day-count selection config and child-question splitting for the booking
 * form. `dayConfig` derives the shared "number of days" selector (and
 * single-listing prices) from the page's listings. `splitChildQuestions`
 * splits questions into required page-level questions and non-required
 * per-parent child questions. */

import {
  type ChildDatesByDayCount,
  pageDayCounts,
  type TicketListing,
} from "#booking/model.ts";
import { packageBundleTotal } from "#booking/price-tree.ts";
import type { BookingTree } from "#booking/tree.ts";
import type { ListingAttributesById } from "#db/attributes.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import { asksEachLine } from "#db/questions/line-answers.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { dayPriceFor, type ListingWithCount } from "#types";
import { foldReserveByChildId } from "./child-pricing.ts";
import type { ChildRenderCtx } from "./types.ts";

/** Price one whole bundle for a given day count on a customisable package
 * page. Each member uses its flat override, else its per-day override, else
 * its entered day price (never base × days). Adds minimum unavoidable child
 * charge and multiplies by fixed package quantity. Walks the canonical tree
 * so selector labels cannot drift from checkout. `customPrices` is empty
 * because pay-more listings cannot join packages. */
const packageDayCountPriceFor =
  (tree: BookingTree, bookableChildren: ReadonlySet<number>) =>
  (days: number): number =>
    packageBundleTotal(tree, days, bookableChildren);

/** Resolve the day-count option pricer for a page. A single customisable
 * package page prices each option as the bundle total. Every other page
 * keeps the pricer from {@link dayConfig} (single-listing day prices or
 * none). */
export const resolveDayCountPriceFor = (
  singlePackagePage: boolean,
  tree: BookingTree,
  bookableChildren: ReadonlySet<number>,
  dayCfg: {
    hasCustomisable: boolean;
    dayCountPriceFor?: ((days: number) => number | null) | undefined;
  },
): ((days: number) => number | null) | undefined =>
  singlePackagePage && dayCfg.hasCustomisable
    ? packageDayCountPriceFor(tree, bookableChildren)
    : dayCfg.dayCountPriceFor;

/**
 * Day-selection config for the booking form, derived from the page's listings.
 * Customisable-days listings drive a shared "number of days" selector. On a
 * single-listing page, each option carries its price and the date duration
 * label is suppressed because the span is chosen.
 */
export const dayConfig = (
  listings: TicketListing[],
  singleListing: ListingWithCount | null,
  childrenByParentId: Map<number, TicketListing[]> | undefined,
  hasPackages: boolean,
): {
  hasCustomisable: boolean;
  dayCounts: number[];
  dayCountPriceFor?: ((days: number) => number | null) | undefined;
  dateDurationDays: number;
} => ({
  dateDurationDays:
    singleListing && !singleListing.customisableDays
      ? singleListing.durationDays
      : 1,
  dayCountPriceFor: singleListing?.customisableDays
    ? (days: number) => dayPriceFor(singleListing, days)
    : undefined,
  dayCounts: pageDayCounts(listings, childrenByParentId, hasPackages),
  hasCustomisable: listings.some((e) => e.listing.customisableDays),
});

/**
 * Split page questions into the required page-level set and the non-required
 * per-parent child render context. A question shared by a page listing and a
 * child renders once at page level. Its id pre-seeds the child context's
 * `rendered` set. Without parents, the page set stays unchanged with no child
 * context.
 */
export const splitChildQuestions = (
  listings: TicketListing[],
  questions: QuestionWithAnswers[],
  questionListingMap: QuestionListingMap | undefined,
  childrenByParentId: Map<number, TicketListing[]> | undefined,
  groupRemainingByGroupId: ReadonlyMap<number, number>,
  childDatesById: ReadonlyMap<string, ChildDatesByDayCount>,
  groupIdsByListingId: ReadonlyMap<number, number[]>,
  attributesByListing: ListingAttributesById,
): { pageQuestions: QuestionWithAnswers[]; childCtx?: ChildRenderCtx } => {
  if (!childrenByParentId || childrenByParentId.size === 0) {
    return { pageQuestions: questions };
  }
  const pageListingIds = new Set(listings.map((e) => e.listing.id));
  // A listing-level question renders once at page level with a field for each
  // listing it asks, so a child's field never sits under its parent.
  const isPageQuestion = (q: QuestionWithAnswers): boolean => {
    const ids = questionListingMap?.get(q.id);
    return asksEachLine(q) || !ids || ids.some((id) => pageListingIds.has(id));
  };
  const pageQuestions = questions.filter(isPageQuestion);
  return {
    childCtx: {
      attributesByListing,
      childDatesById,
      children: childrenByParentId,
      foldReserveByChildId: foldReserveByChildId(
        listings,
        childrenByParentId,
        groupIdsByListingId,
        groupRemainingByGroupId,
      ),
      groupIdsByListingId,
      groupRemainingByGroupId,
      questionListingMap,
      questions,
      rendered: new Set<number>(pageQuestions.map((q) => q.id)),
    },
    pageQuestions,
  };
};
