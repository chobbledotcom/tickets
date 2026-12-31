/**
 * ICS and RSS feed routes for listing syndication (for example Mobilizon integration).
 * Gated behind the Site feature.
 */

import { decryptAttendees } from "#db/attendees/pii.ts";
import { readPage } from "#db/fill-together.ts";
import { imageUrlsFor } from "#db/image-urls.ts";
import { getAttendeesByListingIds } from "#db/listings/attendees.ts";
import { getAllListings } from "#db/listings/records.ts";
import { settingsRead } from "#db/settings/read.ts";
import { userAgents } from "#db/user-agents.ts";
import { withAuth } from "#features/auth/index.ts";
import { activeHolidaysPart } from "#features/holidays/db.ts";
import { isRegistrationClosed } from "#features/http/format.ts";
import {
  icsResponse,
  notFoundResponse,
  rssResponse,
} from "#features/http/response.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import {
  filterByMatchingAssignments,
  logisticsAssignmentsForAttendeesPart,
} from "#features/logistics/db.ts";
import { getNewsPostSummaries } from "#features/news/db.ts";
import { loadCatalogFromScope } from "#features/public/group-liveness.ts";
import { identity, mapById, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  absoluteImageUrls,
  resolveImageReferences,
} from "#shared/images/resolve-references.ts";
import { nowIso } from "#shared/now.ts";
import { publicListingsPageServes } from "#shared/public/listings-mode.ts";
import { PUBLIC_PAGES } from "#shared/public/pages.ts";
import { requirePublicSite } from "#shared/public/site.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session/private-key.ts";
import { type ListingWithCount, sortListings } from "#shared/sort-listings.ts";
import type { Attendee } from "#types";
import {
  buildFeedItems,
  buildIcs,
  buildIcsCalendar,
  buildNewsRss,
  buildRss,
  formatVEvent,
} from "./syndication.ts";

/** Load feed data: open standalone listings plus public bookable groups. Each
 *  syndicated public group replaces its member listings so calendar and RSS
 *  consumers see one entry per group rather than every ticket tier separately.
 *  Children and sold-out parents stay excluded because their links cannot start
 *  a booking. Embedded `img#N` references in descriptions resolve to absolute
 *  site URLs so external feed readers can load them. */
const loadFeedData = async () => {
  const {
    classification,
    groups: publicGroups,
    details: holidays,
    listings: open,
  } = await loadCatalogFromScope("all", activeHolidaysPart, "displayed", null, {
    selectListings: (rows) =>
      rows.filter(
        (listing) => !listing.purchaseOnly && !isRegistrationClosed(listing),
      ),
  });
  const listings = sortListings(open, holidays);
  const candidateGroups = publicGroups.map(({ group, members }) => ({
    group,
    members,
    openMembers: members.filter(
      (member) => !member.purchaseOnly && !isRegistrationClosed(member),
    ),
  }));
  const { childIds, nonStandaloneChildIds, soldOutParentIds } = classification;
  const domain = getEffectiveDomain();
  const rawItems = buildFeedItems({
    candidateGroups,
    childIds,
    holidays,
    listings,
    nonStandaloneChildIds,
    soldOutParentIds,
  });
  const imageUrls = absoluteImageUrls(
    await imageUrlsFor(rawItems.map((item) => item.description)),
    domain,
  );
  const items = rawItems.map((item) => ({
    ...item,
    description: resolveImageReferences(item.description, imageUrls),
  }));
  return {
    domain,
    items,
    listingsPageServes: publicListingsPageServes(
      settingsRead.features.categories,
      settingsRead.publicListingsMode,
    ),
    timezone: settingsRead.timezone,
    title: settingsRead.websiteTitle || t("terms.listings"),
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
  const byListings = settingsRead.calendarFeedsGroupBy === "listings";
  const summary = byListings ? listing.name : attendeeName(attendee);
  const detail = byListings ? attendeeName(attendee) : listing.name;
  return formatVEvent({
    date: listing.date,
    description: `${detail} — open the site for details`,
    dtstamp,
    location: listing.location,
    summary,
    uid: `attendee-${attendee.id}-listing-${listing.id}@${domain}`,
    url: eventUrl(domain, attendee),
  });
};

const assignmentIncludesUser = (
  assignment: { endAgentId: number | null; startAgentId: number | null },
  userId: number,
): boolean => [assignment.startAgentId, assignment.endAgentId].includes(userId);

const filterCalendarFeedAttendees = async <
  Row extends { id: number; listing_id: number },
>(
  attendees: Row[],
  session: { adminLevel: string; userId: number },
): Promise<Row[]> => {
  if (session.adminLevel !== "agent" || attendees.length === 0)
    return attendees;
  const { agentIds, assignments } = await readPage({
    agentIds: userAgents.idsPart(session.userId),
    assignments: logisticsAssignmentsForAttendeesPart(
      attendees.map((a) => a.id),
    ),
  });
  return filterByMatchingAssignments(
    attendees,
    (a) => a.listing_id,
    assignments,
    (assignment) =>
      agentIds.some((agentId) => assignmentIncludesUser(assignment, agentId)),
  );
};

const buildCalendarFeed = async (request: Request): Promise<Response> => {
  if (!settingsRead.calendarFeedsEnabled) {
    return new Response("Not found", { status: 404 });
  }
  return withAuth(
    request,
    { allowApiKey: true, body: "json", roles: ["owner", "manager", "agent"] },
    async (session) => {
      const privateKey = await requireRequestPrivateKey();
      const datedListings = (await getAllListings()).filter((listing) =>
        Boolean(listing.date),
      );
      const listingById = mapById(identity<ListingWithCount>)(datedListings);
      const rawAttendees = await getAttendeesByListingIds(
        datedListings.map((l) => l.id),
        // Operational ICS feed: exclude no-quantity sentinel lines.
        true,
      );
      const filtered = await filterCalendarFeedAttendees(rawAttendees, session);
      const attendees = await decryptAttendees(filtered, privateKey);
      const domain = getEffectiveDomain();
      const dtstamp = nowIso();
      const events = attendees.map((attendee) =>
        buildVEvent({
          attendee,
          domain,
          dtstamp,
          listing: requiredMapValue(listingById, attendee.listing_id),
        }),
      );
      return icsResponse(
        buildIcsCalendar(
          settingsRead.websiteTitle || t("terms.listings"),
          events,
        ),
      );
    },
  );
};

/** A feed route: build the body, then send it, but only on a public site. A
 *  builder with nothing to syndicate returns `null`, and the route sends the
 *  site's not-found page instead. */
const feedRoute =
  (
    send: (body: string) => Response,
    build: () => Promise<string | null>,
  ): ResponseHandler =>
  () =>
    requirePublicSite(async () => {
      const body = await build();
      return body === null ? notFoundResponse() : send(body);
    });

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
        settingsRead.websiteTitle || t("terms.news"),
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
