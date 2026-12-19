/**
 * The booking page's render-only context: the reads only the rendered page
 * needs, so the submit, quote, and API flows never pay for them.
 */

import {
  getGroupRemainingByListingId,
  getSharedGroupCapacities,
} from "#db/attendees/capacity/groups.ts";
import { attributesByTarget, selectedOptionRows } from "#db/attributes.ts";
import { fillTogether, pageRows } from "#db/fill-together.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getActiveHolidays } from "#db/holidays.ts";
import { addTicketPageImageUrls } from "#db/image-urls.ts";
import { settingsRead } from "#db/settings/read.ts";
import { getIframeMode } from "#shared/request-context.ts";
import { allChildListings } from "./child-listings.ts";
import { childCapacityInfo } from "./discovery/combined-capacity.ts";
import { applyBookingPageParentSoldOut } from "./discovery.ts";
import { loadPageMedia } from "./page-media.ts";
import { bookingNavKey, publicNavProps } from "./site-nav.ts";
import type { TicketCtx } from "./types.ts";

/** Only the rendered form pays for the gallery, reviews and attributes. */
const bookingDetails = async (
  target: TicketCtx["galleryTarget"],
  listingIds: number[],
) => {
  const attributes = pageRows(selectedOptionRows("listing", listingIds));
  const media = await loadPageMedia(target, async (reads) => {
    const pageReads = [...attributes.reads, ...reads];
    if (getIframeMode() || !settingsRead.features.site) {
      await fillTogether(pageReads);
      return;
    }
    return publicNavProps(bookingNavKey(target), { pageReads });
  });
  return {
    ...media,
    attributesByListing: attributesByTarget(attributes.rows()),
  };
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
  const [
    childCaps,
    childOwnRemaining,
    holidays,
    membership,
    { attributesByListing, galleryImages, nav, reviews },
  ] = await Promise.all([
    getSharedGroupCapacities(children),
    getGroupRemainingByListingId(children),
    children.length > 0 ? getActiveHolidays() : [],
    listingGroups.getIdsByKeys(allListingIds),
    bookingDetails(ctx.galleryTarget, allListingIds),
    // The layout renders the site footer's markdown on the booking page, so
    // its references resolve like the page's other words. An embedded iframe
    // page shows no footer, so it runs no footer lookup.
    addTicketPageImageUrls({
      ...ctx,
      footer: getIframeMode() ? null : settingsRead.siteFooter,
    }),
  ]);
  const caps = childCapacityInfo(childCaps, childOwnRemaining, membership);
  return {
    ...ctx,
    attributesByListing,
    galleryImages,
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
    reviews,
    ...(nav ? { nav } : {}),
  };
};
