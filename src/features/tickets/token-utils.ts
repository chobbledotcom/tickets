/**
 * Shared utilities for token-based routes (/t/:tokens and /checkin/:tokens)
 */

import type {
  AttendeeWithBookings,
  TokenBookingRow,
} from "#db/attendee-types.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAttendeesByTokens } from "#db/attendees/tokens.ts";
import { packageDisplaysForRows } from "#db/groups/package-display.ts";
import { getListingsWithCountsByIds } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  clearTokenAttempts,
  isTokenRateLimited,
  recordTokenFailure,
} from "#db/token-attempts.ts";
import { byId, compact, unique } from "#fp";
import { notFoundResponse, publicPageResponse } from "#routes/response.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import type { WalletPassData } from "#shared/apple-wallet.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { MAX_TOKEN_404S } from "#shared/limits.ts";
import { listingDetails } from "#shared/listing-details.ts";
import { addPendingWork } from "#shared/pending-work.ts";
import { getRequestClientIp } from "#shared/request-context.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { splitParts } from "#shared/split.ts";
import { buildCheckinUrl } from "#shared/ticket-url.ts";
import { rateLimitedPage } from "#templates/public/errors.tsx";
import {
  type Attendee,
  hasTicketQuantity,
  type ListingWithCount,
} from "#types";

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

/** Build shared wallet pass data from a resolved token entry */
export const buildWalletPassData = (
  entry: TokenEntry,
  token: string,
): WalletPassData => {
  const { listing, attendee } = entry;
  const domain = getEffectiveDomain();
  return {
    ...listingDetails(listing),
    attendeeDate: attendee.date,
    checkinUrl: buildCheckinUrl(token),
    currencyCode: settingsRead.currency,
    organizationName: domain,
    pricePaid: Number(attendee.price_paid),
    quantity: attendee.quantity,
    serialNumber: token,
  };
};

/** Result of looking up a single token's wallet pass data */
export type SingleTokenResult =
  | { ok: true; passData: WalletPassData }
  | { ok: false; response: Response };

/** Look up a single token and build wallet pass data, returning 404 on failure.
 * For multi-listing attendees, returns the first listing's pass data. */
export const lookupSingleTokenPassData = async (
  tokens: string[],
): Promise<SingleTokenResult> => {
  const token = tokens[0];
  if (!token || tokens.length > 1) {
    return { ok: false, response: await notFoundResponse() };
  }

  const { entries } = await resolveTokenEntries([token]);
  const entry = entries[0];
  if (!entry) return { ok: false, response: await notFoundResponse() };
  // A wallet pass uses one member listing, so it misrepresents a package
  // bundle. For a HIDDEN package, it also leaks a member name and location
  // to anyone with the token. The ticket page omits wallet links for package
  // cards, and the direct pass endpoints return 404 to match. Check EVERY
  // booking under the token, not only the first. A merge can leave standalone
  // and package rows on one token, and the pass QR checks them all in. A
  // single-listing pass is wrong whenever ANY row is a package member, even
  // when it does not sort first.
  const packageDisplays = await packageDisplaysForRows(entries);
  if (packageDisplays.size > 0) {
    return { ok: false, response: await notFoundResponse() };
  }
  return { ok: true, passData: buildWalletPassData(entry, token) };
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
  date: booking.start_at ? booking.start_at.slice(0, 10) : null,
  email: "",
  email_owed: booking.email_owed,
  email_pending: base.email_pending,
  end_date: booking.end_at ? booking.end_at.slice(0, 10) : null,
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

/** Decrypt PII in token entries' attendees using the given private key */
export const decryptTokenEntries = async (
  entries: TokenEntry[],
  privateKey: CryptoKey,
): Promise<TokenEntry[]> => {
  const decrypted = await decryptAttendees(
    entries.map((e) => e.attendee),
    privateKey,
  );
  return entries.map((e, i) => ({
    ...e,
    attendee: requireValue(decrypted[i], "Missing decrypted attendee entry"),
  }));
};

/** The tokens that resolved to a real (quantity > 0) line, plus those lines'
 * listing and package IDs. */
export type TokenVerification = {
  verifiedTokens: string[];
  listingIds: number[];
  /** Group 0 retains the evidence of a standalone booking. */
  bookingGroupIds: number[];
};

/**
 * Keep only the tokens whose attendee has at least one real (quantity > 0) line,
 * plus those lines' listing and package IDs. A token resolving solely to
 * no-quantity sentinel lines is dropped, so the success pages never build a
 * `/t` CTA that returns 404.
 */
export const verifyTokensWithRealLine = async (
  tokens: string[],
): Promise<TokenVerification> => {
  const attendees = await getAttendeesByTokens(tokens);
  const verified = tokens
    .map((token, i) => ({
      realBookings: (attendees[i]?.bookings ?? []).filter(hasTicketQuantity),
      token,
    }))
    .filter((entry) => entry.realBookings.length > 0);
  return {
    bookingGroupIds: verified.flatMap((e) =>
      e.realBookings.map((booking) => booking.package_group_id),
    ),
    listingIds: verified.flatMap((e) =>
      e.realBookings.map((b) => b.listing_id),
    ),
    verifiedTokens: verified.map((e) => e.token),
  };
};

/** Resolve tokens to their real entries and report the tokens that found none. */
export const resolveTokenEntries = async (
  tokens: string[],
): Promise<{ entries: TokenEntry[]; failedTokens: string[] }> => {
  const attendees = await getAttendeesByTokens(tokens);
  const entries = await resolveEntries(compact(attendees));
  const resolvedAttendeeIds = new Set(
    entries.map((entry) => entry.attendee.id),
  );
  const failedTokens = tokens.filter((_, index) => {
    const attendee = attendees[index];
    return !attendee || !resolvedAttendeeIds.has(attendee.id);
  });
  return { entries, failedTokens };
};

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
  if (await isTokenRateLimited(ip)) {
    return publicPageResponse(rateLimitedPage, 429);
  }

  const { failedTokens, response } = await lookup();
  if (failedTokens.length > 0) {
    addPendingWork(recordTokenFailure(ip, failedTokens));
  } else if (response.ok) {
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
  render: (verification: TokenVerification) => Promise<Response>,
): Promise<Response> => {
  const attemptedTokens = unique(tokens);
  if (attemptedTokens.length === 0) {
    return render(await verifyTokensWithRealLine(attemptedTokens));
  }

  return runWithTokenAttempts(attemptedTokens, async () => {
    const verification = await verifyTokensWithRealLine(attemptedTokens);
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
