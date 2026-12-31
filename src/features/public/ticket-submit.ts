/**
 * The booking-page framework: builds the render context and funnels every
 * booking scenario through one render, quote, and submit path.
 */

import type { TicketListing } from "#booking/model.ts";
import { notFoundResponse } from "#features/http/response.ts";
import { getBaseUrl } from "#features/http/url.ts";
import type {
  BookingPrefill,
  TicketPrefill,
} from "#features/public/reservations/types.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { parseIsoDateParam } from "#shared/dates/index.ts";
import { matchKey } from "#shared/keys.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import type { ListingWithCount } from "#types";
import { dropChildListings, withActiveListings } from "./page-listings.ts";
import { ticketResponse } from "./ticket-form.ts";
import { buildTicketListingsWithGroupCapacity } from "./ticket-listings.ts";
import { type BookingGroup, getTicketContext } from "./ticket-payment.ts";
import { calculateTicket, submitTicket } from "./ticket-submit/submit.ts";
import {
  applyHiddenNoindex,
  type TicketCtx,
  type TicketSharedContext,
} from "./types.ts";

type BookingRequest = {
  request: Request;
  /** Slugs forming the default `/ticket/<slugs>` form action. */
  slugs: string[];
  listings: TicketListing[];
  groupRemaining?: ReadonlyMap<number, number> | undefined;
  selection?: Parameters<typeof getTicketContext>[1];
  overrides?: Partial<TicketSharedContext> | undefined;
  prefill?: TicketCtx["prefill"] | undefined;
  /** When "calculate", a POST returns a priced quote instead of completing the
   * booking. GET requests still render the page regardless. */
  mode?: "calculate" | undefined;
};

/** Build the rendering context: derive the booking context from the listings
 * and mint a fresh CSRF token. */
const buildTicketCtx = async (
  {
    request,
    slugs,
    listings,
    groupRemaining,
    selection,
    overrides,
    prefill,
  }: BookingRequest,
  showPage: boolean,
): Promise<TicketCtx> => {
  const [sharedCtx] = await Promise.all([
    getTicketContext(listings, selection, showPage, groupRemaining),
    signCsrfToken(),
  ]);
  return {
    baseUrl: getBaseUrl(request),
    slugs,
    ...sharedCtx,
    ...overrides,
    prefill,
  };
};

/** Handle ticket GET/POST orchestrator: render on GET, quote when in calculate
 * mode, otherwise submit. */
export const handleTicket = async (args: BookingRequest): Promise<Response> => {
  const { request, mode } = args;
  const showPage = request.method === "GET";
  const ctx = await buildTicketCtx(args, showPage);
  const response = showPage
    ? ticketResponse(ctx)()
    : mode === "calculate"
      ? await calculateTicket(request, ctx)
      : await submitTicket(request, ctx);
  return applyHiddenNoindex(response, ctx.pageHidden);
};

/**
 * Build a booking pre-fill from query params. Per-listing quantities come from
 * `?q_<id>=n`, used when the order page redirects to `/ticket/<slugs>`. The
 * date selector reads `?date=YYYY-MM-DD`, carried from the /listings date filter
 * into a daily listing's Book CTA (#51). The promo-code box reads
 * `?promo=<code>` from operator links (#2367). A package needs no count
 * pre-fill — its selector already defaults to one bundle.
 */
export const parseQuantityPrefill = (
  request: Request,
  listings: TicketListing[],
): BookingPrefill | undefined => {
  const params = new URL(request.url).searchParams;
  const map = new Map<number, TicketPrefill>(
    listings.flatMap(({ listing }) => {
      const qty = parsePositiveInt(params.get(`q_${listing.id}`) ?? "");
      return qty !== null ? [[listing.id, { quantity: qty }] as const] : [];
    }),
  );
  const date = parseIsoDateParam(params.get("date"));
  const promo = matchKey(params.get("promo") ?? "");
  if (map.size === 0 && date === null && promo === "") return;
  return {
    listings: map,
    ...(date !== null ? { date } : {}),
    ...(promo !== "" ? { promo } : {}),
  };
};

/**
 * A booking-page handler keyed by the URL slugs. `mode` prices the selection as
 * a `/calculate` running-total quote instead of completing the booking. The
 * result type varies: the plain path always renders, while the cart path can
 * fall through with `null`.
 */
export type BySlugsHandler<R> = (
  request: Request,
  slugs: string[],
  mode?: "calculate",
) => R;

export const handleBySlugs: BySlugsHandler<Promise<Response>> = (
  request,
  slugs,
  mode,
) =>
  withActiveListings(slugs, (listings, groupRemaining) =>
    handleTicket({
      groupRemaining,
      listings,
      mode,
      prefill: parseQuantityPrefill(request, listings),
      request,
      slugs,
    }),
  );

/**
 * The booking-page framework entrypoint. Every booking scenario funnels through
 * here — single listing, multi-listing, group, and the order page — so they
 * share one rendering and submission path.
 *
 * `overrides` win over whatever {@link getTicketContext} derives.
 */
export const renderTicketFlow =
  (
    request: Request,
    slugs: string[],
    options: {
      bookingGroup?: BookingGroup;
      groupRemaining?: ReadonlyMap<number, number>;
      overrides?: Partial<TicketSharedContext>;
      prefill?: BookingPrefill;
      mode?: "calculate";
    } = {},
  ) =>
  async (listings: ListingWithCount[]): Promise<Response> => {
    // Indirect entry points (group/order pages, renewals) load listings from
    // membership or a saved cart instead of URL slugs. Without filtering, a
    // child member renders as a standalone quantity row a buyer can book
    // alone. That bypasses the slug guard, which only rejects DIRECT child
    // slugs. Drop children here so they never appear standalone. Their parents
    // stay and re-fold them via `childrenByParentId`.
    const withoutChildren = await dropChildListings(listings);
    // When dropping children leaves nothing, every member was a child — a booking
    // can never start from a child, so the page has nothing
    // standalone-bookable. Render 404 rather than a 200 empty booking page. Every
    // production
    // caller (group/order/renewal) already hands a non-empty set, so this fires
    // exactly for the all-children case.
    if (withoutChildren.length === 0) return notFoundResponse();
    const groupRemaining =
      options.bookingGroup && "groupRemaining" in options.bookingGroup
        ? options.bookingGroup.groupRemaining
        : options.groupRemaining;
    const activeListings =
      options.bookingGroup?.capacity?.ticketsFor(withoutChildren) ??
      (await buildTicketListingsWithGroupCapacity(
        withoutChildren,
        groupRemaining,
      ));
    return handleTicket({
      groupRemaining,
      listings: activeListings,
      mode: options.mode,
      overrides: options.overrides,
      // A caller-supplied pre-fill wins. Otherwise read the query pre-fill so,
      // for example, the order cart's chosen date carries onto a package page.
      prefill: options.prefill ?? parseQuantityPrefill(request, activeListings),
      request,
      selection: options.bookingGroup,
      slugs,
    });
  };
