/**
 * Shared utilities for token-based routes (/t/:tokens and /checkin/:tokens)
 */

import type {
  AttendeeWithBookings,
  TokenBookingRow,
} from "#db/attendee-types.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  attendeesByTokensPart,
  type ConfirmationPage,
  getWalletTicketOrNull,
  type TicketConfirmation,
  ticketConfirmation,
  tokenTicketQueries,
} from "#db/attendees/tokens.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  readPart,
} from "#db/fill-together.ts";
import {
  getListingsWithCountsByIds,
  listingsByIdsQueryPart,
} from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  notFoundResponse,
  publicPageResponse,
} from "#features/http/response.ts";
import type { PathMethodRoute } from "#features/http/types.ts";
import { byId, compact, unique } from "#fp";
import type { WalletPassData } from "#shared/apple-wallet/index.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { MAX_TOKEN_404S } from "#shared/limits.ts";
import { listingDetails } from "#shared/listings/details.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { getRequestClientIp } from "#shared/request/context.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";
import { splitParts } from "#shared/split.ts";
import { buildCheckinUrl } from "#shared/tickets/url.ts";
import { rateLimitedPage } from "#templates/public/errors.tsx";
import {
  type Attendee,
  hasTicketQuantity,
  type ListingWithCount,
} from "#types";
import {
  clearTokenAttempts,
  readTokenAttemptState,
  recordTokenFailure,
} from "./token-attempts.ts";

export type { WalletPassData };

/** Attendee paired with its listing */
export type TokenEntry = {
  attendee: Attendee;
  /** The booking order's ledger event group, or "" for a legacy row whose
   * money records nothing. A modifier leg posts under it. */
  ledgerEventGroup: string;
  listing: ListingWithCount;
  /** The booking row's `parent_listing_id` — the parent this row was folded
   * under (0 for standalone bookings and parent rows themselves). This is the
   * last key of the `listing_attendees` slot alongside `attendee.id`,
   * `listing.id`, `attendee.date`, and `attendee.package_group_id`. Callers
   * can match one booking row instead of a shared (attendee, listing) pair. */
  parentListingId: number;
};

/** Cache wallet responses for 1 hour on CDN, 5 minutes in browser */
export const WALLET_CACHE_CONTROL = "public, max-age=300, s-maxage=3600";

/** Ticket dates use the calendar day on the stored booking. */
const bookingDay = (start: string | null) =>
  start ? start.slice(0, 10) : null;

export type SingleTokenResult =
  | { ok: true; passData: WalletPassData }
  | { ok: false; response: Response };

/** Apple and Google both issue one pass for the first eligible listing. */
export const lookupSingleTokenPassData = async (
  tokens: string[],
): Promise<SingleTokenResult> => {
  const [token] = tokens;
  if (!token || tokens.length > 1) {
    return { ok: false, response: await notFoundResponse() };
  }
  const ticket = await getWalletTicketOrNull(token);
  if (!ticket) return { ok: false, response: await notFoundResponse() };
  return {
    ok: true,
    passData: {
      ...listingDetails(ticket),
      attendeeDate: bookingDay(ticket.startAt),
      checkinUrl: buildCheckinUrl(token),
      currencyCode: settingsRead.currency,
      organizationName: getEffectiveDomain(),
      pricePaid: Number(ticket.pricePaid),
      quantity: ticket.quantity,
      serialNumber: token,
    },
  };
};

/** A token lookup's response and the tokens that resolved no ticket. */
export type TokenLookupOutcome = {
  response: Response;
  failedTokens: string[];
};

/** Build an outcome for a response whose 404 means every token failed. */
export const tokenOutcomeFromResponse = (
  tokens: string[],
  response: Response,
): TokenLookupOutcome => ({
  failedTokens: response.status === 404 ? tokens : [],
  response,
});

/** Handler type for token-based route methods */
export type TokenMethodHandler = (
  request: Request,
  tokens: string[],
) => Promise<TokenLookupOutcome>;

/** Map of HTTP method to handler */
type TokenMethodMap = Record<string, TokenMethodHandler>;

/** Extract the token segment from a path like /prefix/tokens */
export const extractTokenSegment = (
  prefix: string,
  path: string,
): string | null => {
  const pattern = new RegExp(`^/${prefix}/(.+)$`);
  const match = path.match(pattern);
  return match?.[1] ?? null;
};

/** Parse +-separated tokens from a combined string, removing duplicates */
export const parseTokens = (tokensStr: string): string[] =>
  unique(splitParts("+")(tokensStr));

/** Build an Attendee object from base attendee data + one booking's per-listing data.
 * The email badge asks about THIS booking's listing alone. The entry's row
 * stands for one booking. The token read resolved the rule into the row's
 * `email_owed`, so a listing that no longer collects an email never borrows
 * another booking's notice. */
const buildAttendeeView = (
  base: AttendeeWithBookings,
  booking: TokenBookingRow,
): Attendee => ({
  address: "",
  attachment_downloads: booking.attachment_downloads,
  checked_in: booking.checked_in,
  created: base.created,
  date: bookingDay(booking.start_at),
  email: "",
  email_owed: booking.email_owed,
  email_pending: base.email_pending,
  end_date: bookingDay(booking.end_at),
  id: base.id,
  kind: base.kind,
  lat: "",
  listing_id: booking.listing_id,
  lng: "",
  name: "",
  package_group_id: booking.package_group_id,
  parent_listing_id: booking.parent_listing_id,
  payment_id: "",
  phone: "",
  pii_blob: base.pii_blob,
  price_paid: String(booking.price_paid),
  quantity: booking.quantity,
  refunded: booking.refunded === 1,
  remaining_balance: base.remaining_balance,
  special_instructions: "",
  split_logistics_agents: false,
  status_id: base.status_id,
  ticket_token: base.ticket_token,
  ticket_token_index: base.ticket_token_index,
  webhooks_pending: base.webhooks_pending,
});

const entriesForAttendee =
  (listings: ReadonlyMap<number, ListingWithCount>) =>
  (awb: AttendeeWithBookings): TokenEntry[] =>
    awb.bookings.flatMap((booking) => {
      const listing = listings.get(booking.listing_id);
      return listing && hasTicketQuantity(booking)
        ? [
            {
              attendee: buildAttendeeView(awb, booking),
              ledgerEventGroup: booking.ledger_event_group,
              listing,
              parentListingId: booking.parent_listing_id,
            },
          ]
        : [];
    });

/** Fetch all cache misses together. Keep each booking under its own token. */
export const resolveEntries = async (
  attendeesWithBookings: AttendeeWithBookings[],
): Promise<TokenEntry[]> => {
  const ids = unique(
    attendeesWithBookings.flatMap((a) => a.bookings.map((b) => b.listing_id)),
  );
  const rows = await getListingsWithCountsByIds(ids);
  const listings = byId(compact(rows));
  return attendeesWithBookings.flatMap(entriesForAttendee(listings));
};

/** Decrypt PII in token entries' attendees using the request private key */
export const decryptTokenEntries = async (
  entries: TokenEntry[],
): Promise<TokenEntry[]> => {
  const decrypted = await decryptAttendees(entries.map((e) => e.attendee));
  return entries.map((e, i) => ({
    ...e,
    attendee: requireValue(decrypted[i], "Missing decrypted attendee entry"),
  }));
};

const tokenEntriesFrom = (
  tokens: string[],
  attendees: readonly (AttendeeWithBookings | null)[],
  listings: ReadonlyMap<number, ListingWithCount>,
): { entries: TokenEntry[]; failedTokens: string[] } => {
  const entries = compact(attendees).flatMap(entriesForAttendee(listings));
  const resolvedAttendeeIds = new Set(
    entries.map((entry) => entry.attendee.id),
  );
  const failedTokens = tokens.filter((_, index) => {
    const attendee = attendees[index];
    return !attendee || !resolvedAttendeeIds.has(attendee.id);
  });
  return { entries, failedTokens };
};

/** Load tokens and their listings in one batch so callers can join extra reads. */
export const tokenEntriesPart = (
  tokens: string[],
): PagePart<{ entries: TokenEntry[]; failedTokens: string[] }> => {
  if (tokens.length === 0) {
    return knownPart({ entries: [], failedTokens: [] });
  }
  const { listingIds } = tokenTicketQueries(tokens);
  return combinePageParts(
    {
      attendees: attendeesByTokensPart(tokens),
      listings: listingsByIdsQueryPart(listingIds),
    },
    ({ attendees, listings }) =>
      tokenEntriesFrom(tokens, attendees, byId(listings)),
  );
};

/** Answer 404 when no token resolved, or run `render` with the found entries. */
export const withResolvedEntries = async (
  { entries, failedTokens }: { entries: TokenEntry[]; failedTokens: string[] },
  render: (entries: TokenEntry[]) => Promise<Response>,
): Promise<TokenLookupOutcome> => ({
  failedTokens,
  response:
    entries.length === 0 ? await notFoundResponse() : await render(entries),
});

/** Resolve tokens to their real entries and report the tokens that found none. */
export const resolveTokenEntries = (
  tokens: string[],
): Promise<{ entries: TokenEntry[]; failedTokens: string[] }> =>
  readPart(tokenEntriesPart(tokens));

/** Run a token lookup under the per-IP distinct-token limit. Returns 429 when
 * the IP is locked out or the request tests more than the per-request
 * allowance. Otherwise records the failed tokens or clears prior failures after
 * an all-successful lookup. */
const runWithTokenAttempts = async (
  tokens: string[],
  lookup: () => Promise<TokenLookupOutcome>,
): Promise<Response> => {
  // A larger batch can test every token before the failure write locks the
  // IP, so refuse it before any lookup runs.
  if (unique(tokens).length > MAX_TOKEN_404S) {
    return publicPageResponse(rateLimitedPage, 429);
  }

  const ip = getRequestClientIp();
  // No Retry-After: exposing the lockout duration gives brute-force clients a
  // ready-made backoff schedule.
  const attempts = await readTokenAttemptState(ip);
  if (attempts.limited) {
    return publicPageResponse(rateLimitedPage, 429);
  }

  const { failedTokens, response } = await lookup();
  if (failedTokens.length > 0) {
    addPendingWork(recordTokenFailure(ip, failedTokens));
  } else if (response.ok && attempts.hasAttempts) {
    addPendingWork(clearTokenAttempts(ip));
  }
  return response;
};

/**
 * Run a status-based token handler under rate-limit protection. Returns 429
 * when the IP is locked out or the request tests too many tokens. Otherwise
 * records a 404 failure or clears prior failures on a successful response.
 */
export const withTokenRateLimit = (
  tokens: string[],
  run: ResponseHandler,
): Promise<Response> =>
  runWithTokenAttempts(tokens, async () => {
    const response = await run();
    return {
      failedTokens: response.status === 404 ? tokens : [],
      response,
    };
  });

/**
 * Run a query-string token lookup under the same per-IP distinct-token limit
 * as the /t routes. Failed tokens are recorded even when another token
 * verifies. Only an all-successful response clears prior failures. With no
 * tokens, the page renders without the limit check because the lookup cannot
 * leak.
 */
export const withTokenLookupRateLimit = async (
  tokens: string[],
  page: ConfirmationPage,
  render: (verification: TicketConfirmation) => Promise<Response>,
): Promise<Response> => {
  const attemptedTokens = unique(tokens);
  if (attemptedTokens.length === 0) {
    return render(await ticketConfirmation(attemptedTokens, page));
  }

  return runWithTokenAttempts(attemptedTokens, async () => {
    const verification = await ticketConfirmation(attemptedTokens, page);
    const verifiedTokens = new Set(verification.verifiedTokens);
    return {
      failedTokens: attemptedTokens.filter(
        (token) => !verifiedTokens.has(token),
      ),
      response: await render(verification),
    };
  });
};

/**
 * Create a token-based route handler for a given URL prefix.
 * Extracts tokens from the path, dispatches to method handlers, and applies
 * the per-IP token limit.
 */
export const createTokenRoute =
  (prefix: string, methods: TokenMethodMap): PathMethodRoute =>
  (request, path, method) => {
    const tokensStr = extractTokenSegment(prefix, path);
    if (!tokensStr) return Promise.resolve(null);

    const handler = methods[method];
    if (!handler) return Promise.resolve(null);

    const tokens = parseTokens(tokensStr);
    return runWithTokenAttempts(tokens, () => handler(request, tokens));
  };
