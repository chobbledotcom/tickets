// effects: pure

import type { BuildTreeInput } from "#booking/build-tree.ts";
import {
  type CartDateItem,
  cartConflictMessages,
} from "#booking/cart-conflicts.ts";
import {
  bookableChildIds,
  customisableLengthItems,
  type TicketListing,
} from "#booking/model.ts";
import { packageLimitInfo } from "#booking/package-cap.ts";
import {
  explicitStandaloneIds,
  type PagePackage,
} from "#booking/page-packages.ts";
import { shownListingIds } from "#booking/tree.ts";
import { siteAllowsAction } from "#features/app/action-availability.ts";
import { reviewsSection } from "#features/reviews/public-body.tsx";
import { reviewLabels } from "#features/reviews/public-labels.ts";
import { once } from "#fp";
import { t } from "#i18n";
import { daysAgo } from "#shared/dates/index.ts";
import type { Field } from "#shared/forms/field.ts";
import { Flash, requestFlash } from "#shared/forms/flash.tsx";
import { ctxStandInNames } from "#shared/packages/privacy.ts";
import { getIframeMode } from "#shared/request/context.ts";
import { ErrorNote } from "#templates/components/error.tsx";
import { Layout } from "#templates/layout.tsx";
import { PublicNav } from "#templates/public/shared.tsx";
import type { ItemImageColumns, ListingWithCount } from "#types";
import {
  buildPageTree,
  headerListing,
  packagePageAvailability,
  unavailableMessage,
} from "./availability.ts";
import {
  buildContactFields,
  pageOrChildPaid,
  pagePaid,
} from "./contact-fields.ts";
import {
  dayConfig,
  resolveDayCountPriceFor,
  splitChildQuestions,
} from "./day-config.ts";
import { TicketPageForm, TicketPageHeader } from "./form.tsx";
import { pageAnswerLines } from "./line-questions.tsx";
import { buildPageListingRows } from "./listing-rows.ts";
import { ticketPageHeadExtra } from "./og-tags.ts";
import { canHideSoloQuantity } from "./quantities.ts";
import type { TicketPageOptions } from "./types.ts";

type TicketHeaderInput = {
  attributesByListing: NonNullable<TicketPageOptions["attributesByListing"]>;
  baseUrl: string | undefined;
  groupDescription: string | undefined;
  groupImage: ItemImageColumns | undefined;
  groupName: string | undefined;
  singleListing: ListingWithCount | null;
  slugs: string[];
};

interface TicketHeaderData {
  headExtra: string | undefined;
  headerDescription: string | null | undefined;
  headerImage: ItemImageColumns | null;
  headerName: string | undefined;
  listingAttributes: ReturnType<
    TicketHeaderInput["attributesByListing"]["get"]
  >;
  pastDays: number | null;
  title: string;
}

/** Resolve group-first header details and the single-listing fallback once. */
const resolveTicketHeader = ({
  attributesByListing,
  baseUrl,
  groupDescription,
  groupImage,
  groupName,
  singleListing,
  slugs,
}: TicketHeaderInput): TicketHeaderData => {
  // Caller-supplied group metadata takes priority because the caller knows the
  // page the customer landed on. Plain listing pages fall back to the listing.
  const headerName = groupName ?? singleListing?.name;
  const headerDescription = groupDescription ?? singleListing?.description;
  const headerImage = groupImage?.imageUrl ? groupImage : singleListing;
  return {
    headExtra: ticketPageHeadExtra(
      headerImage,
      headerName,
      headerDescription,
      slugs,
      baseUrl,
    ),
    headerDescription,
    headerImage,
    headerName,
    listingAttributes: singleListing
      ? attributesByListing.get(singleListing.id)
      : undefined,
    pastDays: singleListing?.date ? daysAgo(singleListing.date) : null,
    title: headerName || t("public.multi.title"),
  };
};

/** The page's cart conflict notes. Drop a name only when every page path that
 * offers the listing conceals it. */
const cartConflicts = (
  cartDateItems: readonly CartDateItem[],
  listings: TicketListing[],
  packages: readonly PagePackage[],
  childrenByParentId: Map<number, TicketListing[]>,
  shownListingIds: ReadonlySet<number>,
): string[] => {
  const concealed = ctxStandInNames({
    childrenByParentId,
    packages,
  }).byListingId;
  return cartConflictMessages({
    dateItems: cartDateItems.filter(
      (item) => shownListingIds.has(item.id) || !concealed.has(item.id),
    ),
    lengthItems: customisableLengthItems(
      listings.filter(
        (entry) =>
          shownListingIds.has(entry.listing.id) ||
          !concealed.has(entry.listing.id),
      ),
    ),
  });
};

const ticketActions = (slugs: string[], actionUrl: string | undefined) => {
  if (actionUrl) return { actionUrl, calculateUrl: undefined };
  const path = slugs.join("+");
  return {
    actionUrl: actionUrl ?? `/ticket/${path}`,
    calculateUrl: `/calculate/${path}`,
  };
};

/**
 * Ticket page - register for one or more listings
 * Single listings show rich details (image, description, date, location).
 * Multiple listings show a compact row layout with per-listing quantity selectors.
 */
export const ticketPage = ({
  listings,
  slugs,
  error,
  dates,
  cartDateItems = [],
  terms,
  questions,
  questionListingMap,
  baseUrl,
  groupName,
  groupDescription,
  groupImage,
  galleryImages = [],
  reviews = [],
  prefill,
  actionUrl,
  addOns,
  promoCodesEnabled,
  renewal,
  childrenByParentId = new Map(),
  childDatesById,
  groupRemainingByGroupId = new Map(),
  groupIdsByListingId = new Map(),
  packages = [],
  packageGroupRemainingByGroupId = new Map(),
  packageMemberGroupIds = new Map(),
  attributesByListing = new Map(),
  nav,
}: TicketPageOptions): string => {
  // The canonical booking tree drives node identity and stable form field names
  // via nodeQuantityFieldName and nodePriceFieldName. Each bookable path gets
  // one node, so a member added by its own slug also gets a standalone row.
  const treeInput: BuildTreeInput = {
    childrenByParentId,
    listings,
    packages,
    standaloneListingIds: explicitStandaloneIds(
      listings.map((info) => info.listing),
      packages,
      slugs,
    ),
  };
  const { rows, standaloneRowIds, singlePackagePage, tree } = buildPageTree(
    treeInput,
    packages.length,
  );
  const inIframe = getIframeMode();
  const { packageLimits, soldOut: allUnavailable } = packagePageAvailability(
    packages,
    tree,
    listings,
    standaloneRowIds,
    packageLimitInfo(
      listings,
      childrenByParentId,
      packageGroupRemainingByGroupId,
      packageMemberGroupIds,
    ),
  );
  const actions = ticketActions(slugs, actionUrl);
  const blocked = !siteAllowsAction(actions.actionUrl, "POST");
  const allClosed = blocked || listings.every((e) => e.isClosed);
  const paidInput = { addOns, listings, packages, standaloneRowIds };
  const fields: Field[] = buildContactFields(
    listings,
    childrenByParentId,
    pagePaid(paidInput),
    pageOrChildPaid({ ...paidInput, childrenByParentId }),
  );
  const hasDaily = listings.some((e) => e.listing.listingType === "daily");

  const singleListing = headerListing(listings, packages);
  const isSingleListing = singleListing !== null;

  const dayCfg = dayConfig(
    listings,
    singleListing,
    childrenByParentId,
    packages.length > 0,
  );
  const { hasCustomisable, dayCounts, dateDurationDays } = dayCfg;
  const dayCountPriceFor = resolveDayCountPriceFor(
    singlePackagePage,
    tree,
    bookableChildIds(childrenByParentId),
    dayCfg,
  );

  const availableListings = listings.filter((e) => !e.isSoldOut && !e.isClosed);
  const [available] = availableListings;
  const hideQuantity =
    packages.length === 0 &&
    availableListings.length === 1 &&
    available?.maxPurchasable === 1 &&
    canHideSoloQuantity(
      available.listing.id,
      prefill?.listings.get(available.listing.id),
    );

  const { pageQuestions, childCtx } = splitChildQuestions(
    listings,
    questions ?? [],
    questionListingMap,
    childrenByParentId,
    groupRemainingByGroupId,
    childDatesById ?? new Map(),
    groupIdsByListingId,
    attributesByListing,
  );

  const listingArea = buildPageListingRows({
    attributesByListing,
    childCtx,
    hideQuantity,
    isSingleListing,
    packageLimits,
    prefill,
    // A renewal page prices its tiers by months per unit, not tickets.
    renewal: renewal === true,
    rows,
    singlePackagePage,
    standaloneRowIds,
  });

  const {
    headExtra,
    headerDescription,
    headerImage,
    headerName,
    listingAttributes,
    pastDays,
    title,
  } = resolveTicketHeader({
    attributesByListing,
    baseUrl,
    groupDescription,
    groupImage,
    groupName,
    singleListing,
    slugs,
  });

  return String(
    <Layout
      beforeContent={!inIframe && nav ? <PublicNav {...nav} /> : undefined}
      bodyClass={inIframe ? "iframe" : undefined}
      contentClassName="public-page"
      family="public"
      headExtra={headExtra}
      title={title}
    >
      {headerName && !inIframe && (
        <TicketPageHeader
          galleryImages={galleryImages}
          headerDescription={headerDescription}
          headerImage={headerImage}
          headerName={headerName}
          listingAttributes={listingAttributes}
          pastDays={pastDays}
          singleListing={singleListing}
        />
      )}
      {error ? <Flash error={error} /> : requestFlash()}

      {allUnavailable || blocked ? (
        <ErrorNote>{unavailableMessage(allClosed, isSingleListing)}</ErrorNote>
      ) : (
        <TicketPageForm
          {...actions}
          addOns={addOns}
          answerLines={once(() =>
            pageAnswerLines({
              childrenByParentId,
              hideQuantity,
              listings,
              packageLimits,
              prefill,
              quantityMaxFor: listingArea.quantityMaxFor,
              tree,
            }),
          )}
          cartConflicts={cartConflicts(
            cartDateItems,
            listings,
            packages,
            childrenByParentId,
            shownListingIds(tree.nodes),
          )}
          dates={dates}
          dayCountPriceFor={dayCountPriceFor}
          dayCounts={dayCounts}
          durationDays={dateDurationDays}
          fields={fields}
          hasCustomisable={hasCustomisable}
          hasDaily={hasDaily}
          hideQuantity={hideQuantity}
          isPackage={singlePackagePage}
          isSingleListing={isSingleListing}
          listingRows={listingArea.html}
          prefill={prefill}
          promoCodesEnabled={promoCodesEnabled}
          questionListingMap={questionListingMap}
          questions={pageQuestions}
          terms={terms}
        />
      )}
      {!inIframe &&
        reviewsSection(reviews, reviewLabels(), t("common.customer_reviews"))}
    </Layout>,
  );
};
