// effects: pure
/**
 * Shared types, constants, and tiny utilities for public ticket routes
 */

import type { TicketListing } from "#booking/model.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import type { AddOnOption } from "#db/modifier-resolve.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { splitParts } from "#shared/split.ts";
import type {
  GroupAvailability,
  TicketAvailabilityData,
  TicketDisplayFields,
  TicketRenderExtras,
} from "#templates/public/reservations/types.ts";
import type { ListingWithCount } from "#types";

/** Parent listing id → its bookable-child candidates, each hydrated to a
 * {@link TicketListing} so availability (isSoldOut/isClosed/maxPurchasable) is
 * resolved for the gate/render. Empty when the parents flag is off or the page
 * has no parents. Children are never added to `ctx.listings` (they are not URL
 * slugs). */
export type ChildrenByParentId = Map<number, TicketListing[]>;

/** Ticket shared context shape */
export type TicketSharedContext = TicketDisplayFields &
  TicketAvailabilityData & {
    dates: string[];
    terms: string;
    questions: QuestionWithAnswers[];
    questionListingMap: QuestionListingMap;
    /** Parent→children relationship for the page's listings (see
     * {@link ChildrenByParentId}). Empty map when the flag is off or none apply. */
    childrenByParentId: ChildrenByParentId;
    /** The header entity whose image gallery the public page renders: the group
     * on a group page, or the sole listing on a single-listing page. Null for a
     * multi-listing combo. Just the reference — the images are read lazily on the
     * render path only ({@link renderCtx}), so submit/quote/API flows pay no
     * read. The kind is only ever these two, so the nav can highlight the
     * entity's own chain. */
    galleryTarget: { type: "group" | "listing"; id: number } | null;
    /** Whether the page root is hidden. A group is the root, not its members. */
    pageHidden: boolean;
    /** The package bundles sold on this page, in page order — each carrying its
     * own member ids, per-package quantities, price overrides, and hide flag. A
     * single-package page is an array of one. A plain listing page is empty. */
    packages: PagePackage[];
    /** Maps each capped group used by package members or their required
     * children to its remaining spots, and each listing to its group ids. One
     * package consumes its members' fixed quantities plus one child unit per
     * booked parent unit from each group. A package's count is bounded by
     * `floor(remaining / demand)` across its own group and any shared capped
     * pool. Empty when no packages or caps apply. Carried on the shared context
     * so page render, submit clamp, and API share one ceiling
     * ({@link packageBundleLimit}). Always set by {@link getTicketContext}
     * (empty Maps for package-less pages) so callers need no fallback. */
    packageGroupRemainingByGroupId: ReadonlyMap<number, number>;
    packageMemberGroupIds: ReadonlyMap<number, number[]>;
    siteToken?: string;
    /** Opt-in add-ons offered for the page's listings (empty when none apply). */
    addOns: AddOnOption[];
  };

/** Shared rendering context for ticket pages */
export type TicketCtx = TicketSharedContext &
  GroupAvailability &
  TicketRenderExtras & {
    slugs: string[];
    listings: TicketListing[];
  };

/** Shared context provider for ticket pages */
export type TicketContextProvider = (
  listings: TicketListing[],
) => Promise<TicketSharedContext>;

/** Listing with selected quantity */
export type ListingQty = { listing: ListingWithCount; qty: number };

/** Registration closed message for form submissions */
export const REGISTRATION_CLOSED_SUBMIT_MESSAGE =
  "Sorry, registration closed while you were submitting.";

/** Parse slugs from a slug string (can contain + separator for multiple listings) */
export const parseSlugs: (slug: string) => string[] = splitParts("+");

/** Set noindex signal header on response. Middleware converts it to X-Robots-Tag. */
export const applyNoindex = (response: Response): Response => {
  response.headers.set("x-robots-noindex", "true");
  return response;
};

/** Set noindex signal header on response for hidden listings */
export const applyHiddenNoindex = (
  response: Response,
  hidden: boolean,
): Response => (hidden ? applyNoindex(response) : response);
