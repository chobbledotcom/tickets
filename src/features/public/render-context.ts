/**
 * The booking page's render-only context: the reads only the rendered page
 * needs, so the submit, quote, and API flows never pay for them.
 */

import {
  sharedGroupCapacitiesRowsPart,
  stockFromCapacityRows,
} from "#db/attendees/capacity/groups.ts";
import { pageRows, readPage, whenPart } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { ticketPageImageUrlsPart } from "#db/image-urls.ts";
import { imageColumns } from "#db/images.ts";
import { settingsRead } from "#db/settings/read.ts";
import { selectedAttributesPart } from "#features/attributes/db.ts";
import { activeHolidaysPart, type Holiday } from "#features/holidays/db.ts";
import { bookingFieldsPart } from "#features/modifiers/resolve-db.ts";
import { getIframeMode } from "#shared/request-context.ts";
import { allChildListings } from "./child-listings.ts";
import { childCapacityInfo } from "./discovery/combined-capacity.ts";
import { applyBookingPageParentSoldOut } from "./discovery.ts";
import { pageMedia } from "./page-media.ts";
import { bookingNavKey, publicMenu } from "./site-nav.ts";
import type { TicketCtx } from "./types.ts";

/** Only the rendered form pays for the gallery, reviews and attributes. */
export const bookingPageFields = async (
  target: TicketCtx["galleryTarget"],
  pageListingIds: number[],
  allListingIds: number[],
  includeHolidays = false,
) => {
  const { fields, holidays, ...details } = await readPage({
    attributesByListing: selectedAttributesPart("listing", allListingIds),
    fields: bookingFieldsPart(pageListingIds, allListingIds),
    holidays: includeHolidays ? activeHolidaysPart() : pageRows<Holiday>(null),
    ...pageMedia(target),
    ...(!getIframeMode() && settingsRead.features.site
      ? { nav: publicMenu(bookingNavKey(target)) }
      : {}),
  });
  return { fields: { ...fields, ...details }, holidays };
};

/** The render-only view of the context: a parent whose children are all
 * unavailable is projected to sold-out. The GET page shows the parent sold
 * out (no Book control) instead of a normal form that only fails at submit.
 * Bookability uses the combined parent+child group demand. The children's
 * group-remaining is fetched date-less, like discovery. The authoritative
 * date-specific check is the fold at submit. The submit/quote paths keep the
 * un-projected `ctx`, so the fold's authoritative child rejection still runs
 * with its clear error. */
export const renderCtx = async (ctx: TicketCtx): Promise<TicketCtx> => {
  const children = allChildListings(ctx.childrenByParentId);
  const allListingIds = [
    ...ctx.listings.map((l) => l.listing.id),
    ...children.map((c) => c.id),
  ];
  const { childCapsRows, holidays, membership } = await readPage({
    childCapsRows: sharedGroupCapacitiesRowsPart(children),
    holidays: whenPart(children.length > 0, activeHolidaysPart, []),
    // The layout renders the site footer's markdown on the booking page, so
    // its references resolve like the page's other words. An embedded iframe
    // page shows no footer, so it runs no footer lookup.
    images: ticketPageImageUrlsPart({
      ...ctx,
      footer: getIframeMode() ? null : settingsRead.siteFooter,
    }),
    membership: listingGroups.idsByKeyPart(allListingIds),
  });
  const childCaps = stockFromCapacityRows(childCapsRows, children, membership);
  const caps = childCapacityInfo(childCaps, membership);
  return {
    ...ctx,
    ...(ctx.galleryTarget?.type === "group"
      ? { groupImage: imageColumns(ctx.galleryImages[0]) }
      : {}),
    // The PER-GROUP remaining drives the per-parent quantity clamp. The clamp
    // keys on the SPECIFIC group a parent and child share. A parent sharing
    // a capped group with its child offers only floor(sharedRemaining / 2)
    // orders. The render ctx carries it so `childCappedMax` sees it.
    // Submit/quote keep it unset.
    groupIdsByListingId: membership,
    groupRemainingByGroupId: childCaps.remaining,
    listings: applyBookingPageParentSoldOut(
      ctx.listings,
      ctx.childrenByParentId,
      caps,
      holidays,
    ),
  };
};
