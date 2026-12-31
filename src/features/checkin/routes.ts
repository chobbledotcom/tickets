/**
 * Check-in routes - /checkin/:tokens
 * GET: Shows attendee details and check-in/check-out button
 * POST: Sets check-in status based on explicit check_in form field (PRG pattern)
 */

import {
  rosterBookings,
  type TicketMove,
  type TicketPair,
  ticketCount,
} from "#booking/ticket-moves.ts";
import { moveTicketsAndLog, ticketsWord } from "#db/attendees/door-moves.ts";
import { readPage } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { siteAllowsAction } from "#features/app/action-availability.ts";
import { authFailure } from "#features/auth/failures.ts";
import {
  type AuthPolicy,
  type AuthSession,
  withAuth,
} from "#features/auth/index.ts";
import {
  cookieSessionLookupPart,
  getAuthenticatedSession,
} from "#features/auth/session.ts";
import {
  htmlResponse,
  notFoundResponse,
  publicPageResponse,
  redirectResponse,
} from "#features/http/response.ts";
import { getSearchParam } from "#features/http/url.ts";
import {
  getAgentRunSheetBookings,
  runSheetBookingKey,
  userAgentIdsQuery,
} from "#features/logistics/run-sheet-db.ts";
import {
  createTokenRoute,
  decryptTokenEntries,
  resolveTokenEntries,
  type TokenEntry,
  type TokenMethodHandler,
  tokenEntriesPart,
  withResolvedEntries,
} from "#features/tickets/token-utils.ts";
import { filter, lazyRef, map, requiredMapValue } from "#fp";
import { getEffectiveDomain } from "#shared/config.ts";
import { addDays } from "#shared/dates/index.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import { todayDateInTz } from "#shared/timezone/index.ts";
import {
  type Attendee,
  DOOR_ADMIN_LEVELS,
  isDoorRole,
  isStaffRole,
} from "#types";
import { checkinAdminPage, checkinPublicPage } from "./templates.tsx";

const CHECKIN_FORM: AuthPolicy<"form"> = {
  body: "form",
  roles: DOOR_ADMIN_LEVELS,
};

const checkinPath = (tokens: string[]): string =>
  `/checkin/${tokens.join("+")}`;

/** What "Check In All" tells the door: the tickets it admitted, or that
 * every ticket on the token was already in. */
const admitMessage = (admitted: number, total: number): string =>
  admitted === 0
    ? `Already checked in ${ticketsWord(total)}`
    : `Checked in ${ticketsWord(admitted)}`;

/** Decrypt entries' attendees using the current request's private key */
const decryptEntries = async (entries: TokenEntry[]): Promise<TokenEntry[]> => {
  const privateKey = await requireRequestPrivateKey();
  return decryptTokenEntries(entries, privateKey);
};

const agentRunSheetDates = (): string[] => {
  const today = todayDateInTz(settingsRead.timezone);
  return [today, addDays(today, 1)];
};

const entryBookingRef = (entry: TokenEntry): TicketPair => ({
  attendeeId: entry.attendee.id,
  listingId: entry.listing.id,
});

const entryRunSheetKey = (entry: TokenEntry): string =>
  runSheetBookingKey({
    attendeeId: entry.attendee.id,
    date: entry.attendee.date,
    listingId: entry.listing.id,
    packageGroupId: entry.attendee.package_group_id,
    parentListingId: entry.parentListingId,
  });

const entriesVisibleToSession = async (
  session: AuthSession,
  entries: TokenEntry[],
): Promise<TokenEntry[]> => {
  if (isDoorRole(session.adminLevel)) return entries;
  if (session.adminLevel !== "agent") return [];

  // The agent sees booking rows whose drop-off or collection leg is on their
  // run sheet for today or tomorrow. Matching at row granularity ensures a
  // row outside the run sheet never leaks alongside an assigned sibling row.
  const allowedBookings = await getAgentRunSheetBookings(
    userAgentIdsQuery(session.userId),
    agentRunSheetDates(),
    entries.map(entryBookingRef),
  );
  const allowedKeys = new Set(allowedBookings.map(runSheetBookingKey));
  return filter((entry: TokenEntry) =>
    allowedKeys.has(entryRunSheetKey(entry)),
  )(entries);
};

/** The facts a door-only login can read from a ticket row: who, which listing
 * and day, how many places, and the check-in state. Contact details stay
 * behind — the ticket itself never shows them either. Blank fields also hide
 * their table columns outright. */
const doorSafeEntries = (entries: TokenEntry[]): TokenEntry[] =>
  map((entry: TokenEntry) => ({
    ...entry,
    attendee: {
      ...entry.attendee,
      address: "",
      email: "",
      phone: "",
      special_instructions: "",
    },
  }))(entries);

const renderAdminCheckin = async (
  request: Request,
  tokens: string[],
  entries: TokenEntry[],
  page: {
    canCheckIn: boolean;
    doorOnly: boolean;
    linkAdminPages: boolean;
  },
): Promise<Response> => {
  const decrypted = await decryptEntries(entries);
  const shown = page.doorOnly ? doorSafeEntries(decrypted) : decrypted;
  const message = getSearchParam(request, "message");
  return htmlResponse(
    checkinAdminPage(
      shown,
      rosterBookings(shown.map((entry) => entry.attendee)),
      checkinPath(tokens),
      message,
      getEffectiveDomain(),
      settingsRead.phonePrefix,
      page,
    ),
  );
};

/** Handle GET /checkin/:tokens - show current status */
const handleCheckinGet: TokenMethodHandler = async (request, tokens) => {
  const { resolved } = await readPage({
    resolved: tokenEntriesPart(tokens),
    session: await cookieSessionLookupPart(request),
  });
  return withResolvedEntries(resolved, async (entries) => {
    const session = await getAuthenticatedSession(request);
    if (!session) {
      return publicPageResponse(checkinPublicPage);
    }

    const visibleEntries = await entriesVisibleToSession(session, entries);
    // Door roles can toggle check-in. Only staff can follow attendee and
    // listing links into admin, which a scanner login cannot open. A door-only
    // login (a scanner) reads door facts only. An agent's own delivery rows
    // still show contact details, which the run sheet needs. The toggle form
    // renders only when POST can change a row.
    const door = isDoorRole(session.adminLevel);
    const canCheckIn =
      door &&
      siteAllowsAction(request.url, "POST") &&
      entries.some((e) => !e.attendee.refunded && !e.listing.purchaseOnly);
    return visibleEntries.length === 0
      ? authFailure("html", "forbidden")
      : renderAdminCheckin(request, tokens, visibleEntries, {
          canCheckIn,
          doorOnly: door && !isStaffRole(session.adminLevel),
          linkAdminPages: isStaffRole(session.adminLevel),
        });
  });
};

/** Move the door's tickets with their activity rows. Each (person, listing)
 * pair logs only tickets it really moved. A line already in that state is not
 * written or logged again, and a refunded line never moves. Returns the count
 * of moved tickets. */
const commitDoorMoves = async (
  entries: readonly TokenEntry[],
  moves: readonly TicketMove[],
  checkedIn: boolean,
): Promise<number> => {
  const listingNames = new Map(
    entries.map((e) => [e.listing.id, e.listing.name]),
  );
  const listingName = (listingId: number): string =>
    requiredMapValue(listingNames, listingId);
  return ticketCount(
    await moveTicketsAndLog(
      checkedIn ? "admit" : "release",
      moves,
      (move) =>
        `Customer checked ${checkedIn ? "in" : "out"} ${ticketsWord(move.count)} for '${listingName(move.listingId)}'`,
    ),
  );
};

/** Handle POST /checkin/:tokens - set check-in status from form field */
const handleCheckinPost: TokenMethodHandler = async (request, tokens) => {
  const [getFailedTokens, setFailedTokens] = lazyRef<string[]>(() => []);
  const response = await withAuth(
    request,
    CHECKIN_FORM,
    async (_session, form) => {
      const { entries, failedTokens } = await resolveTokenEntries(tokens);
      setFailedTokens(failedTokens);
      if (entries.length === 0) return notFoundResponse();

      const checkedIn = form.get("checkIn") === "true";
      // The write needs no contact details, so the rows stay sealed.
      // Refunded rows and purchase-only ("No Check-In") listing rows are
      // excluded. A package QR shared with a checkable member must not
      // silently mark the no-check-in member as attended.
      const eligibleEntries = filter(
        (e: TokenEntry) => !e.attendee.refunded && !e.listing.purchaseOnly,
      )(entries);

      if (eligibleEntries.length === 0) {
        return redirectResponse(
          `${checkinPath(tokens)}?message=${encodeURIComponent(
            "No tickets on this token can be checked in",
          )}`,
        );
      }

      const moves = map((a: Attendee) => ({
        attendeeId: a.id,
        count: a.quantity,
        listingId: a.listing_id,
      }))(eligibleEntries.map((e) => e.attendee));
      const moved = await commitDoorMoves(eligibleEntries, moves, checkedIn);

      const message = checkedIn
        ? admitMessage(moved, ticketCount(moves))
        : "Checked out";
      return redirectResponse(
        `${checkinPath(tokens)}?message=${encodeURIComponent(message)}`,
      );
    },
  );
  return { failedTokens: getFailedTokens(), response };
};

/** Route check-in requests */
export const routeCheckin = createTokenRoute("checkin", {
  GET: handleCheckinGet,
  POST: handleCheckinPost,
});
