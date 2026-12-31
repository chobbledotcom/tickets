/**
 * Renewal route — handles GET/POST for /renew/?t=<token>
 *
 * Lets a customer pick from the qualifying renewal tier listings and pay for
 * any quantity of months. Reuses `handleTicket` so the picker UI, validation,
 * CSRF, and Stripe checkout flow stay the same as the regular ticket form.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { datelessGroupRemainingForListingsPart } from "#db/attendees/capacity/groups.ts";
import { readPage } from "#db/fill-together.ts";
import { listingLinkParts } from "#db/listing-parents.ts";
import { getBuiltSiteByRenewalTokenIndex } from "#features/built-sites/db.ts";
import {
  notFoundResponse,
  publicPageResponse,
} from "#features/http/response.ts";
import { listingDateToCalendarDate } from "#shared/dates/index.ts";
import { formatDateLabel } from "#shared/dates/labels.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import { getQualifyingTierListings } from "#shared/renewal/tier.ts";
import { renewalErrorPage } from "./renewal-templates.tsx";
import { renderTicketFlow } from "./ticket-submit.ts";
import { applyNoindex } from "./types.ts";

const renewalActionUrl = encodedAfter("/renew/?t=");

/** Shared GET/POST handler: resolve token, build context, call handleTicket. */
export const handleRenewal = async (request: Request): Promise<Response> => {
  const token = new URL(request.url).searchParams.get("t");
  if (!token) return notFoundResponse();
  const site = await getBuiltSiteByRenewalTokenIndex(await hmacHash(token));
  if (!site) return notFoundResponse();

  const tiers = await getQualifyingTierListings();
  if (tiers.length === 0) {
    return applyNoindex(
      await publicPageResponse(
        () => renewalErrorPage({ siteName: site.name }),
        503,
      ),
    );
  }

  const ids = tiers.map((tier) => tier.id);
  const { groupRemaining } = await readPage({
    groupRemaining: datelessGroupRemainingForListingsPart(ids),
    ...listingLinkParts(ids),
  });

  const deadlineDate = site.readOnlyFrom
    ? listingDateToCalendarDate(site.readOnlyFrom)
    : null;

  return applyNoindex(
    await renderTicketFlow(request, [], {
      groupRemaining,
      overrides: {
        actionUrl: renewalActionUrl(token),
        groupDescription: deadlineDate
          ? `Current deadline: ${formatDateLabel(
              deadlineDate,
            )}. Pick a tier and quantity below.`
          : "Pick a tier and quantity below.",
        groupName: `Renew ${site.name}`,
        siteToken: token,
        terms: "",
      },
    })(tiers),
  );
};
