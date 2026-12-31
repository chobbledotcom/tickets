/** Paid payment flow, availability checks, and the booking page context. */

import { intersect } from "@std/collections/intersect";
import { type BuildTreeInput, buildBookingTree } from "#booking/build-tree.ts";
import type { ChildChoices } from "#booking/child-choices.ts";
import { bookingDateFields } from "#booking/date-fields.ts";
import {
  type FoldBase,
  type FoldChildrenResult,
  foldBookingTree,
  resolvedByNodeKey,
} from "#booking/fold-tree.ts";
import type { TicketListing } from "#booking/model.ts";
import {
  buildPagePackage,
  combinedPackageTerms,
  explicitStandaloneIds,
  type PagePackage,
} from "#booking/page-packages.ts";
import type { BookingTree } from "#booking/tree.ts";
import type { LineBooking } from "#db/attendee-types.ts";
import { attendeesApi } from "#db/attendees/api.ts";
import { readPage, whenPart } from "#db/fill-together.ts";
import type { PackagePrices } from "#db/groups/statements.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  activeHolidaysPart,
  getActiveHolidays,
} from "#features/holidays/db.ts";
import { checkoutResponse } from "#features/http/payment-response.ts";
import { getBaseUrl } from "#features/http/url.ts";
import { bookingFieldsPart } from "#features/modifiers/resolve-db.ts";
import {
  type CheckoutOutcome,
  startCheckoutWith,
} from "#payment/checkout-outcome.ts";
import {
  type CheckoutIntent,
  getActivePaymentProvider,
  type PaymentProvider,
} from "#payment/index.ts";
import { dispatchKind, type KindAnswers } from "#shared/fp/bind.ts";
import { logDebug } from "#shared/logger.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Group, ListingWithCount } from "#types";
import {
  buildChildDatesById,
  dailyDateItems,
  keepDatesSomeChildCanServe,
  keepPackageDatesChildrenCanServe,
  singleDailyParent,
} from "./booking-dates.ts";
import {
  allChildListings,
  listingIdsWithChildren,
  loadChildrenByParentId,
  loadPackageCapacity,
  type PackageCapacity,
} from "./child-listings.ts";
import { judgeSubmittedCart } from "./judge-cart.ts";
import { bookingPageFields } from "./render-context.ts";
import type {
  GroupAvailability,
  TicketRenderExtras,
} from "./reservations/types.ts";
import { listingsWithQuantity } from "./ticket-form.ts";
import type {
  ChildrenByParentId,
  ListingQty,
  TicketCtx,
  TicketSharedContext,
} from "./types.ts";

/** What starting a checkout with the site's provider answered. */
export type CheckoutStart = { kind: "no_provider" } | CheckoutOutcome;

/** The debug lines that close each checkout start. */
const checkoutNotes = (
  label: string,
): KindAnswers<CheckoutStart, string[]> => ({
  checkout: ({ sessionId }) => [
    `Checkout result for ${label}: session=${sessionId}`,
  ],
  checkout_failed: () => [
    `Checkout result for ${label}: null`,
    `Checkout redirect failed for ${label}: no session URL`,
  ],
  checkout_refused: ({ error }) => [
    `Checkout validation error for ${label}: ${error}`,
  ],
  no_provider: () => [`No payment provider configured for ${label} checkout`],
});

/** Ask a configured provider for a checkout session. */
const askProvider = (
  provider: PaymentProvider,
  label: string,
  request: Request,
  intent: CheckoutIntent,
): Promise<CheckoutOutcome> => {
  logDebug("Payment", `Using provider=${provider.type} for ${label}`);
  const baseUrl = getBaseUrl(request);
  logDebug("Payment", `Creating checkout session baseUrl=${baseUrl}`);
  return startCheckoutWith(provider, intent, baseUrl);
};

/** Start a checkout with the site's provider, and log each step. */
export const startProviderCheckout = async (
  label: string,
  request: Request,
  intent: CheckoutIntent,
): Promise<CheckoutStart> => {
  logDebug("Payment", `Starting ${label} checkout`);
  const provider = await getActivePaymentProvider();
  const start: CheckoutStart = provider
    ? await askProvider(provider, label, request, intent)
    : { kind: "no_provider" };
  for (const note of dispatchKind(checkoutNotes(label), start.kind, start)) {
    logDebug("Payment", note);
  }
  return start;
};

/** Shows a checkout failure on the page that started it. */
type CheckoutError = (
  message: string,
  status: number,
) => Response | Promise<Response>;

/** The page response for each checkout start. A checkout opens in a popup in
 * iframe mode, because Stripe cannot run in iframes. */
export const checkoutStartResponses = (
  onError: CheckoutError,
): KindAnswers<CheckoutStart, Response | Promise<Response>> => ({
  checkout: ({ checkoutUrl }) => checkoutResponse(checkoutUrl),
  checkout_failed: () =>
    onError("Failed to create payment session. Please try again.", 500),
  checkout_refused: ({ error }) => onError(error, 400),
  no_provider: () =>
    onError(
      "Payments are not configured. Please contact the administrator.",
      500,
    ),
});

/** Start a checkout, then redirect to it or show the error. */
export const runCheckoutFlow = async (
  label: string,
  request: Request,
  intent: CheckoutIntent,
  onError: CheckoutError,
): Promise<Response> => {
  const start = await startProviderCheckout(label, request, intent);
  return dispatchKind(checkoutStartResponses(onError), start.kind, start);
};

/** Whether all selected listings have available spots (one batched query). */
export const checkAvailability = (
  listings: TicketListing[],
  quantities: Map<number, number>,
  date?: string | null,
  dayCount = 1,
): Promise<boolean> =>
  attendeesApi.checkBatchAvailability(
    buildBookings(
      listingsWithQuantity(listings, quantities),
      date ?? null,
      dayCount,
    ),
    date,
  );

const buildBookings = (
  selected: ListingQty[],
  date: string | null,
  dayCount: number,
): LineBooking[] =>
  selected.map(({ listing, qty }) => ({
    listingId: listing.id,
    quantity: qty,
    ...bookingDateFields(listing, date, dayCount),
  }));

/** Build the pure {@link BuildTreeInput} from a resolved ticket context, so
 * the fold walks the same canonical tree render builds. Each package member
 * builds as a FIXED/override node, plus a standalone node when the cart added
 * it by its own slug. Other listings build as standalone nodes. A regular group
 * carries no id on the ctx yet, so its members build as standalone nodes with
 * identical fold field names. */
/* jscpd:ignore-start -- small object projection coincidence */
export const ctxToBuildTreeInput = (ctx: TicketCtx): BuildTreeInput => ({
  childrenByParentId: ctx.childrenByParentId,
  listings: ctx.listings,
  packages: ctx.packages,
  standaloneListingIds: explicitStandaloneIds(
    ctx.listings.map((info) => info.listing),
    ctx.packages,
    ctx.slugs,
  ),
});
/* jscpd:ignore-end */

/**
 * Fold every in-cart parent's selected children into the order. Build the
 * canonical {@link BookingTree} from the resolved context and pass it to
 * {@link foldBookingTree}. Package members, group members, and standalone
 * parents all fold through one recursive tree walk. Returns the expanded
 * listing set, quantity and custom-price maps, and per-(child, parent)
 * allocations. Holidays are fetched once, only when a parent with children is
 * in the cart. A daily child validates the resolved date against its own
 * calendar.
 */
export const foldSelectedChildren = async (
  ctx: TicketCtx,
  choices: ChildChoices,
  base: FoldBase,
  prebuiltTree?: BookingTree,
): Promise<FoldChildrenResult> => {
  // A caller that already built the ctx's tree passes it in instead of walking
  // the graph twice per request. For example, the API book path builds it for
  // the cap.
  const tree = prebuiltTree ?? buildBookingTree(ctxToBuildTreeInput(ctx));
  const resolved = resolvedByNodeKey(
    ctx.listings,
    ctx.childrenByParentId,
    tree,
  );
  const hasFoldableParent = tree.nodes.some(
    (node) =>
      node.children.length > 0 &&
      (base.quantities.get(node.listingId) ?? 0) > 0,
  );
  if (!hasFoldableParent)
    return foldBookingTree(tree, resolved, choices, base, []);
  const holidays = await getActiveHolidays();
  // The submitted cart asks the one judge first: an option the form cannot
  // book refuses here, before the walk prices it. Capacity stays with the
  // walk and the checkout's SQL.
  const verdict = judgeSubmittedCart({ base, choices, ctx, holidays });
  if (!verdict.ok) return { error: verdict.error, ok: false };
  return foldBookingTree(tree, resolved, choices, base, holidays);
};

export type BookingGroup = { group: Group } & (
  | {
      pricing: null;
      capacity: null;
      groupRemaining?: ReadonlyMap<number, number>;
    }
  | { pricing: PackagePrices; capacity: PackageCapacity }
);

export const prepareBookingGroup = async (
  group: Group,
  pricing: PackagePrices | null,
  members: readonly ListingWithCount[],
  groupRemaining?: ReadonlyMap<number, number>,
): Promise<BookingGroup> =>
  pricing
    ? {
        capacity: await loadPackageCapacity(members, groupRemaining),
        group,
        pricing,
      }
    : {
        capacity: null,
        group,
        pricing: null,
        ...(groupRemaining ? { groupRemaining } : {}),
      };

/** The page header whose gallery is shown: a group takes priority, otherwise a
 * sole listing supplies the header. A multi-listing page has no one gallery. */
export const ticketGalleryTarget = (
  activeListings: readonly TicketListing[],
  group?: Group,
): TicketSharedContext["galleryTarget"] => {
  if (group) return { id: group.id, type: "group" };
  if (activeListings.length === 1) {
    const sole = requireValue(
      activeListings[0],
      "Single gallery listing missing",
    );
    return { id: sole.listing.id, type: "listing" };
  }
  return null;
};

type CartSelection = {
  capacity: PackageCapacity;
  packages: PagePackage[];
  roots: readonly { hidden: boolean }[];
};

/** Only the roots the visitor chose decide the page's robots policy. */
const bookingSelection = (
  listings: TicketListing[],
  listingIds: number[],
  selection: BookingGroup | CartSelection | undefined,
) => {
  if (selection && "roots" in selection) {
    return {
      group: undefined,
      packages: selection.packages,
      pageHidden: selection.roots.some((root) => root.hidden),
    };
  }
  const group = selection?.group;
  return {
    group,
    packages: selection?.pricing
      ? [buildPagePackage(selection.group, listingIds, selection.pricing)]
      : [],
    pageHidden: group?.hidden ?? listings.some(({ listing }) => listing.hidden),
  };
};

/** The page's rendered fields, daily dates and holidays. The rendered page
 * reads holidays in the same batch as its fields. Submit and quote paths read
 * holidays only when the page has children. */
const loadBookingPage = async (
  activeListings: TicketListing[],
  galleryTarget: TicketCtx["galleryTarget"],
  listingIds: number[],
  allListingIds: number[],
  childrenByParentId: ChildrenByParentId,
  groupDescription: string | undefined,
  packages: readonly PagePackage[],
  terms: string,
  showPage: boolean,
) => {
  const hasChildren = childrenByParentId.size > 0;
  const needsHolidays =
    hasChildren ||
    activeListings.some(({ listing }) => listing.listingType === "daily");
  if (showPage) {
    const rendered = await bookingPageFields({
      allListingIds,
      children: allChildListings(childrenByParentId),
      childrenByParentId,
      galleryTarget,
      groupDescription,
      includeHolidays: needsHolidays,
      listings: activeListings,
      packages,
      pageListingIds: listingIds,
      terms,
    });
    return {
      cartDateItems: await dailyDateItems(activeListings, rendered.holidays),
      fields: rendered.fields,
      holidays: rendered.holidays,
      listings: rendered.listings,
    };
  }
  const { fields, holidays } = await readPage({
    fields: bookingFieldsPart(listingIds, allListingIds),
    holidays: whenPart(needsHolidays, activeHolidaysPart, []),
  });
  return {
    cartDateItems: await dailyDateItems(activeListings, holidays),
    fields,
    holidays,
    listings: activeListings,
  };
};

export const getTicketContext = async (
  activeListings: TicketListing[],
  selection?: BookingGroup | CartSelection,
  showPage = false,
  groupRemaining?: ReadonlyMap<number, number>,
): Promise<
  TicketSharedContext &
    GroupAvailability &
    TicketRenderExtras & { listings: TicketListing[] }
> => {
  const listingIds = activeListings.map((e) => e.listing.id);
  const { group, packages, pageHidden } = bookingSelection(
    activeListings,
    listingIds,
    selection,
  );
  const capacity = selection?.capacity;
  const knownGroupRemaining =
    selection && "groupRemaining" in selection
      ? selection.groupRemaining
      : groupRemaining;
  const childrenByParentId =
    capacity?.childrenByParentId ??
    (await loadChildrenByParentId(activeListings, knownGroupRemaining));
  const globalTerms = settingsRead.terms;
  const galleryTarget = ticketGalleryTarget(activeListings, group);
  const allListingIds = listingIdsWithChildren(listingIds, childrenByParentId);
  const terms = group
    ? group.termsAndConditions || globalTerms || ""
    : combinedPackageTerms(packages, globalTerms || "");
  const {
    cartDateItems,
    fields,
    holidays,
    listings: loadedListings,
  } = await loadBookingPage(
    activeListings,
    galleryTarget,
    listingIds,
    allListingIds,
    childrenByParentId,
    group?.description,
    packages,
    terms,
    showPage,
  );
  // The dates the page can offer start from what EVERY daily listing supports.
  const sharedDates = intersect(...cartDateItems.map((item) => item.dates));
  const dailyParent = singleDailyParent(activeListings, childrenByParentId);
  const dates = dailyParent
    ? keepDatesSomeChildCanServe(sharedDates, dailyParent.children, {
        fixedDays: dailyParent.fixedDays,
        holidays,
      })
    : packages.length > 0
      ? keepPackageDatesChildrenCanServe(
          activeListings,
          childrenByParentId,
          sharedDates,
          holidays,
        )
      : sharedDates;
  const childDatesById = buildChildDatesById(
    activeListings,
    childrenByParentId,
    holidays,
  );
  return {
    galleryImages: [],
    ...fields,
    cartDateItems,
    childDatesById,
    childrenByParentId,
    dates,
    galleryTarget,
    listings: loadedListings,
    packageGroupRemainingByGroupId:
      capacity?.groupRemainingByGroupId ?? new Map<number, number>(),
    packageMemberGroupIds:
      capacity?.groupIdsByListingId ?? new Map<number, number[]>(),
    packages,
    pageHidden,
    terms,
    ...(group
      ? { groupDescription: group.description, groupName: group.name }
      : {}),
  };
};
