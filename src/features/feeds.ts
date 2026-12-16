/**
 * ICS and RSS feed routes for listing syndication (for example Mobilizon integration).
 * Gated behind the Site feature.
 */

import { decryptAttendees } from "#db/attendees/pii.ts";
import { getAttendeesByListingIds } from "#db/listings/attendees.ts";
import { getAllListings } from "#db/listings/records.ts";
import {
  filterByMatchingAssignments,
  getLogisticsAssignmentsForAttendees,
} from "#db/logistics.ts";
import { getNewsPostSummaries } from "#db/news-posts.ts";
import { settingsRead } from "#db/settings/read.ts";
import { userAgents } from "#db/user-agents.ts";
import { identity, mapById, requiredMapValue, uniqueBy } from "#fp";
import { withAuth } from "#routes/auth.ts";
import {
  buildFeedItems,
  buildIcs,
  buildIcsCalendar,
  buildNewsRss,
  buildRss,
  escapeIcs,
  type FeedData,
  formatIcsDate,
  itemScheduleLines,
} from "#routes/feeds/syndication.ts";
import { isRegistrationClosed } from "#routes/format.ts";
import { classifyForDiscovery } from "#routes/public/discovery.ts";
import { loadDecidedGroups } from "#routes/public/group-liveness.ts";
import {
  icsResponse,
  notFoundResponse,
  rssResponse,
} from "#routes/response.ts";
import { createRouter, defineRoutes } from "#routes/router.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { isPublicListing } from "#shared/listing-visibility.ts";
import { nowIso } from "#shared/now.ts";
import { PUBLIC_PAGES } from "#shared/public-pages.ts";
import { requirePublicSite } from "#shared/public-site.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type ListingWithCount,
  loadSortedListings,
} from "#shared/sort-listings.ts";
import type { Attendee } from "#types";

/** Load feed data: open standalone listings plus public bookable groups. Each
 *  syndicated public group replaces its member listings so calendar and RSS
 *  consumers see one entry per group rather than every ticket tier separately.
 *  Children and sold-out parents stay excluded because their links cannot start
 *  a booking. */
const loadFeedData = async (): Promise<FeedData> => {
  const [{ listings }, publicGroups] = await Promise.all([
    loadSortedListings(
      (e) => isPublicListing(e) && !e.purchaseOnly && !isRegistrationClosed(e),
    ),
    loadDecidedGroups("bookable"),
  ]);
  const openMembersByGroupId = new Map(
    publicGroups.map(({ group, members }) => [
      group.id,
      members.filter(
        (member) => !member.purchaseOnly && !isRegistrationClosed(member),
      ),
    ]),
  );
  const regularOpenMembers = publicGroups.flatMap(({ group }) =>
    group.isPackage ? [] : requiredMapValue(openMembersByGroupId, group.id),
  );
  const { childIds, nonStandaloneChildIds, soldOutParentIds } =
    await classifyForDiscovery(
      uniqueBy((listing: ListingWithCount) => listing.id)([
        ...listings,
        ...regularOpenMembers,
      ]),
    );
  return {
    domain: getEffectiveDomain(),
    items: buildFeedItems({
      childIds,
      listings,
      nonStandaloneChildIds,
      openMembersByGroupId,
      publicGroups,
      soldOutParentIds,
    }),
    title: settingsRead.websiteTitle || "Listings",
  };
};

const eventUrl = (domain: string, attendee: Attendee): string =>
  `https://${domain}/admin/attendees/${attendee.id}`;

const attendeeName = (attendee: Attendee): string =>
  attendee.name || `Customer ${attendee.id}`;

const buildVEvent = (opts: {
  attendee: Attendee;
  domain: string;
  dtstamp: string;
  listing: ListingWithCount;
}): string => {
  const { attendee, domain, dtstamp, listing } = opts;
  const summary =
    settingsRead.calendarFeedsGroupBy === "listings"
      ? listing.name
      : attendeeName(attendee);
  const description =
    settingsRead.calendarFeedsGroupBy === "listings"
      ? attendeeName(attendee)
      : listing.name;
  return [
    "BEGIN:VEVENT",
    `UID:attendee-${attendee.id}-listing-${listing.id}@${domain}`,
    `DTSTAMP:${dtstamp}`,
    `SUMMARY:${escapeIcs(summary)}`,
    `DESCRIPTION:${escapeIcs(`${description} — open the site for details`)}`,
    `URL:${eventUrl(domain, attendee)}`,
    ...itemScheduleLines(listing),
    "END:VEVENT",
  ].join("\r\n");
};

const assignmentIncludesUser = (
  assignment: { endAgentId: number | null; startAgentId: number | null },
  userId: number,
): boolean => [assignment.startAgentId, assignment.endAgentId].includes(userId);

const filterCalendarFeedAttendees = async (
  attendees: Attendee[],
  session: { adminLevel: string; userId: number },
): Promise<Attendee[]> => {
  if (session.adminLevel !== "agent") return attendees;
  const [assignments, agentIds] = await Promise.all([
    getLogisticsAssignmentsForAttendees(attendees.map((a) => a.id)),
    userAgents.getIds(session.userId),
  ]);
  return filterByMatchingAssignments(
    attendees,
    (a) => a.listing_id,
    assignments,
    (assignment) =>
      agentIds.some((agentId) => assignmentIncludesUser(assignment, agentId)),
  );
};

/* jscpd:ignore-start */
const buildCalendarFeed = async (request: Request): Promise<Response> => {
  if (!settingsRead.calendarFeedsEnabled) {
    return new Response("Not found", { status: 404 });
  }
  return withAuth(
    request,
    { allowApiKey: true, body: "json", roles: ["owner", "manager", "agent"] },
    async (session) => {
      const privateKey = await requireRequestPrivateKey();
      const listings = await getAllListings();
      const listingById = mapById(identity<ListingWithCount>)(listings);
      const rawAttendees = await getAttendeesByListingIds(
        listings.map((l) => l.id),
        // Operational ICS feed: exclude no-quantity sentinel lines.
        true,
      );
      const attendees = await filterCalendarFeedAttendees(
        await decryptAttendees(rawAttendees, privateKey),
        session,
      );
      const domain = getEffectiveDomain();
      const dtstamp = formatIcsDate(nowIso());
      const events = attendees.flatMap((attendee) => {
        const listing = listingById.get(attendee.listing_id);
        return listing?.date
          ? [buildVEvent({ attendee, domain, dtstamp, listing })]
          : [];
      });
      return icsResponse(
        buildIcsCalendar(settingsRead.websiteTitle || "Listings", events),
      );
    },
  );
};
/* jscpd:ignore-end */

/** A feed route: build the body, then send it, but only on a public site. A
 *  builder with nothing to syndicate returns `null`, and the route sends the
 *  site's not-found page instead. */
const feedRoute =
  (send: (body: string) => Response, build: () => Promise<string | null>) =>
  (): Promise<Response> =>
    requirePublicSite(async () => {
      const body = await build();
      return body === null ? notFoundResponse() : send(body);
    }) as Promise<Response>;

/** Handle GET /feeds/listings.ics */
const handleIcs = feedRoute(icsResponse, async () =>
  buildIcs(await loadFeedData()),
);

/** Handle GET /feeds/listings.rss */
const handleRss = feedRoute(rssResponse, async () =>
  buildRss(await loadFeedData()),
);

/** Handle GET /feeds/news.rss — a site with no posts has no news feed, the
 *  same answer `/news` gives. */
const handleNewsRss = feedRoute(rssResponse, async () => {
  const posts = await getNewsPostSummaries();
  return posts.length === 0
    ? null
    : buildNewsRss(
        posts,
        getEffectiveDomain(),
        settingsRead.websiteTitle || "News",
      );
});

/** Feed routes */
export const routeFeed = createRouter(
  defineRoutes({
    "GET /caldav/events.ics": buildCalendarFeed,
    [PUBLIC_PAGES.listingsIcs.get]: handleIcs,
    [PUBLIC_PAGES.listingsRss.get]: handleRss,
    [PUBLIC_PAGES.newsRss.get]: handleNewsRss,
  }),
);
