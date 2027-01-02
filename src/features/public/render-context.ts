/**
 * The booking page's render-only context: the reads only the rendered page
 * needs, so the submit, quote, and API flows never pay for them.
 */

import type { TicketListing } from "#booking/model.ts";
import type { PagePackage } from "#booking/page-packages.ts";
import {
  sharedGroupCapacitiesRowsPart,
  stockFromCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import { knownPart, pageRows, readPage } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { addPageImageUrls, ticketPageImageUrlsPart } from "#db/image-urls.ts";
import { imageColumns } from "#db/images.ts";
import { settingsRead } from "#db/settings/read.ts";
import { selectedAttributesPart } from "#features/attributes/db.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { bookingFieldsPart } from "#features/modifiers/resolve-db.ts";
import { getIframeMode } from "#shared/request/context.ts";
import type { ListingWithCount } from "#types";
import { childCapacityInfo } from "./discovery/combined-capacity.ts";
import { applyBookingPageParentSoldOut } from "./discovery.ts";
import { pageMedia } from "./page-media.ts";
import { bookingNavKey, publicMenu } from "./site-nav.ts";
import type { ChildrenByParentId, GalleryTarget } from "./types.ts";

export type BookingPageRenderInput = {
  allListingIds: number[];
  children: ListingWithCount[];
  childrenByParentId: ChildrenByParentId;
  galleryTarget: GalleryTarget;
  groupDescription?: string | undefined;
  includeHolidays: boolean;
  listings: TicketListing[];
  packages: readonly PagePackage[];
  pageListingIds: number[];
  terms: string;
};

/** Only the rendered form pays for gallery, reviews, attributes, footer
 *  images, and child group caps. Everything loads in one page batch. */
export const bookingPageFields = async ({
  allListingIds,
  children,
  childrenByParentId,
  galleryTarget,
  groupDescription,
  includeHolidays,
  listings,
  packages,
  pageListingIds,
  terms,
}: BookingPageRenderInput) => {
  const membershipPlan = listingGroups.idsByKeyPart(allListingIds);
  const cachedMembership =
    membershipPlan.reads.length === 0 ? await membershipPlan.rows() : null;
  const { childCapsRows, fields, holidays, membership, ...details } =
    await readPage({
      attributesByListing: selectedAttributesPart("listing", allListingIds),
      childCapsRows: sharedGroupCapacitiesRowsPart(
        children,
        undefined,
        cachedMembership ?? undefined,
      ),
      fields: bookingFieldsPart(pageListingIds, allListingIds),
      holidays: includeHolidays
        ? activeHolidaysPart()
        : pageRows<Holiday>(null),
      // The layout renders the site footer's markdown on the booking page, so
      // its references resolve like the page's other words. An embedded iframe
      // page shows no footer, so it runs no footer lookup.
      images: ticketPageImageUrlsPart({
        footer: getIframeMode() ? null : settingsRead.siteFooter,
        ...(groupDescription === undefined ? {} : { groupDescription }),
        listings,
        packages,
        questions: [],
        terms,
      }),
      membership: cachedMembership
        ? knownPart(cachedMembership)
        : membershipPlan,
      ...pageMedia(galleryTarget),
      ...(!getIframeMode() && settingsRead.features.site
        ? { nav: publicMenu(bookingNavKey(galleryTarget)) }
        : {}),
    });
  await addPageImageUrls(fields.questions.map((question) => question.text));
  const childCaps = stockFromCapacityRows(childCapsRows, children, membership);
  const caps = childCapacityInfo(childCaps, membership);
  return {
    fields: {
      ...fields,
      ...details,
      ...(galleryTarget?.type === "group"
        ? { groupImage: imageColumns(details.galleryImages[0]) }
        : {}),
      // The PER-GROUP remaining drives the per-parent quantity clamp.
      groupIdsByListingId: membership,
      groupRemainingByGroupId: childCaps.remaining,
    },
    holidays,
    listings: applyBookingPageParentSoldOut(
      listings,
      childrenByParentId,
      caps,
      holidays,
    ),
  };
};
