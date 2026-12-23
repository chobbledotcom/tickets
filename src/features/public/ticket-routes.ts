/**
 * Route definitions, endpoint handlers, and the routeTicket router
 */

import { hmacHash } from "#crypto/hashing.ts";
import { getGroupBySlugIndex } from "#db/groups.ts";
import { getListingWithCountBySlug } from "#db/listings/records.ts";
import { notFoundResponse, publicPageResponse } from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import {
  verifyTokensWithRealLine,
  withTokenLookupRateLimit,
} from "#routes/tickets/token-utils.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { getEmailConfig, hostEmail } from "#shared/email.ts";
import { generateQrSvg } from "#shared/qr.ts";
import { requireValue } from "#shared/required-value.ts";
import { splitParts } from "#shared/split.ts";
import { successPage } from "#templates/payment.tsx";
import { handleCartBySlugs } from "./cart.ts";
import { getVisibleGroupMembers, groupBookable } from "./group-liveness.ts";
import { handleGroupTicketBySlug } from "./groups.ts";
import { standalonePageServes } from "./page-listings.ts";
import { handleQrBookGet } from "./qr-book.ts";
import { handleBySlugs } from "./ticket-submit.ts";
import { parseSlugs } from "./types.ts";

/** Get the email from-address if email is configured. Returns empty string if not. */
export const getFromEmailIfConfigured = async (): Promise<string> => {
  const config = (await getEmailConfig()) ?? hostEmail.getHostConfig();
  return config?.fromAddress ?? "";
};

/** Handle GET /ticket/reserved - reservation success page */
const handleReservedGet = (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const tokensParam = url.searchParams.get("tokens");
  const normalizedTokens = tokensParam?.replaceAll(" ", "+") ?? "";
  const tokens = splitParts("+")(normalizedTokens);
  // Resolve and filter the tokens like /payment/success, under the same
  // per-IP distinct-token limit as the /t routes. A miss still renders this
  // page with 200, so the limit keys off verification, not the status. Show
  // the "booking confirmed" CTA only when a quantity > 0 line exists. That
  // prevents a no-quantity token from linking to a 404.
  return withTokenLookupRateLimit(
    tokens,
    () => verifyTokensWithRealLine(tokens),
    async ({ verifiedTokens }) => {
      const ticketUrl =
        verifiedTokens.length > 0 ? `/t/${verifiedTokens.join("+")}` : null;
      const fromEmail = ticketUrl ? await getFromEmailIfConfigured() : "";
      return publicPageResponse(() => successPage({ fromEmail, ticketUrl }));
    },
  );
};

/**
 * Build a `/ticket` (book) or `/calculate` (quote) slug handler. `mode` picks
 * booking or quote for the listing lookup. For a single missing slug, it
 * carries through to the group fallback because group forms post the group
 * slug. A multi-slug URL with a PACKAGE takes the cart path instead.
 */
const slugHandler =
  (mode?: "calculate") =>
  async (request: Request, { slug }: { slug: string }): Promise<Response> => {
    const slugs = parseSlugs(slug);
    if (slugs.length > 1) {
      const cartResponse = await handleCartBySlugs(request, slugs, mode);
      if (cartResponse) return cartResponse;
    }
    const response = await handleBySlugs(request, slugs, mode);
    if (response.status === 404 && slugs.length === 1) {
      return handleGroupTicketBySlug(
        request,
        requireValue(slugs[0], "Single ticket slug missing"),
        mode,
      );
    }
    return response;
  };

/** Handle ticket request: try listings by slugs, fall back to group for single slugs */
const handleTicketBySlug = slugHandler();

/** Handle the `/calculate/<slugs>` running-total POST, with the same group
 * fallback as {@link handleTicketBySlug} but pricing rather than booking. */
const handleCalculateBySlug = slugHandler("calculate");

/** Generate a QR code SVG response for a given slug */
const qrResponse = async (slug: string): Promise<Response> => {
  const ticketUrl = `https://${getEffectiveDomain()}/ticket/${slug}`;
  const svg = await generateQrSvg(ticketUrl);
  return new Response(svg, {
    headers: { "content-type": "image/svg+xml" },
  });
};

/** Handle GET /ticket/:slug/qr (listing first, then group fallback) */
export const handleTicketQrGet = async (
  _request: Request,
  { slug }: { slug: string },
): Promise<Response> => {
  const listing = await getListingWithCountBySlug(slug);
  // Match the standalone page gate. A child has no page and an inactive listing
  // is off, so refuse QRs for dead ends.
  if (listing) {
    return (await standalonePageServes(listing))
      ? qrResponse(slug)
      : notFoundResponse();
  }

  const slugIndex = await hmacHash(slug);
  const group = await getGroupBySlugIndex(slugIndex);
  // A group QR encodes `/ticket/<group>`, which offers nothing to book when no
  // member is standalone-bookable. That happens when every member is a child or
  // a sold-out parent. For a PACKAGE the whole bundle must fit. Use the same
  // gate as `/listings` so the QR 404s when the target page offers nothing to
  // book.
  if (group) {
    return (await groupBookable(group, await getVisibleGroupMembers(group)))
      ? qrResponse(slug)
      : notFoundResponse();
  }

  return notFoundResponse();
};

/** Public ticket routes */
const publicRoutes = defineRoutes({
  "GET /ticket/:slug": handleTicketBySlug,
  "GET /ticket/:slug/qr": handleTicketQrGet,
  "GET /ticket/:slug/qr-book": handleQrBookGet,
  "GET /ticket/reserved": handleReservedGet,
  "POST /calculate/:slug": handleCalculateBySlug,
  "POST /ticket/:slug": handleTicketBySlug,
});

/** Route ticket requests */
export const routeTicket = createRouter(publicRoutes);
