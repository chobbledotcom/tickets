/**
 * The payment-cancelled / declined page and its "try again" link.
 *
 * SumUp's hosted checkout has a single redirect URL for every outcome, so a
 * card decline lands on the same redirect as a cancel. Both render this
 * friendly page rather than a "contact support" error.
 */

import { bookedPathGroupIds, lineGroupIds } from "#booking/signed-metadata.ts";
import { getGroupsInOrder } from "#db/groups.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { extractIntent } from "#features/api/payment-processing/metadata.ts";
import { paymentErrorResponse } from "#features/payment-response.ts";
import { bookableGroups } from "#features/public/group-liveness.ts";
import { lacksStandalonePublicPage } from "#features/public/page-listings.ts";
import { publicPageResponse } from "#features/response.ts";
import { t } from "#i18n";
import type { BookingIntent } from "#shared/booking-intent.ts";
import { hasNamedBookingPath } from "#shared/package-privacy.ts";
import type { ValidatedPaymentSession } from "#shared/payments.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { paymentCancelPage } from "#templates/payment.tsx";

/** The retry link for a cancelled checkout. Returns null whenever the target
 * page no longer serves, so a "Try again" link never dead-ends. A listing can
 * lose its own page mid-checkout, a bundle can cease to be bookable, and a
 * group can stop being a package. */
const retryHrefFor = async (
  intent: BookingIntent,
  listing: { id: number; slug: string },
): Promise<string | null> => {
  // A balance checkout selects no path, so its cancellation never retries.
  if (intent.balanceAttendeeId !== undefined) return null;
  const standaloneHref = async () =>
    (await lacksStandalonePublicPage(listing.id))
      ? null
      : `/ticket/${listing.slug}`;
  const groups = await getGroupsInOrder([...lineGroupIds(intent.items)]);
  const packages = groups.filter((group) => group.isPackage);
  const [retry] = await bookableGroups(packages);
  if (retry) return `/ticket/${retry.slug}`;
  // Falling back to the member's own page needs a purchase that named it: a
  // standalone path, or a package that showed its listings. A concealed or
  // unresolved package is no evidence of permission.
  const disclosureGroupIds = bookedPathGroupIds(
    intent.items,
    intent.allocations ?? [],
    listing.id,
  );
  const displays = new Map(
    packages.map((group) => [
      group.id,
      { hideListings: group.hidePackageListings },
    ]),
  );
  if (!hasNamedBookingPath(displays, disclosureGroupIds)) return null;
  return standaloneHref();
};

/** Render the payment-cancelled page for a session's first listing. */
export const cancelPageResponse = async (
  session: ValidatedPaymentSession,
  logFailure: (detail: string) => void,
): Promise<Response> => {
  // A sealed order is pruned after its windows close. The signed listing hint
  // still names the page, and with no order there is no path to retry.
  const intent = await extractIntent(session);
  const listingId =
    intent?.items[0]?.e ?? parsePositiveInt(session.metadata.listing) ?? 0;
  const listing = await getListingWithCount(listingId);
  if (!listing) {
    logFailure(
      `Listing not found (session=${session.id}, listingId=${listingId})`,
    );
    return paymentErrorResponse(t("payment.error.listing_not_found"), 404);
  }
  // A package checkout retries against the bundle's own page, not a member's
  // standalone page (which can hide members or use override prices/quantities).
  const retryHref =
    intent === null ? null : await retryHrefFor(intent, listing);
  return publicPageResponse(() => paymentCancelPage(listing, retryHref));
};
