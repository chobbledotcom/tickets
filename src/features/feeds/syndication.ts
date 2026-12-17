// effects: pure
/**
 * Pure feed assembly and ICS/RSS serialization for `/feeds/listings.ics`,
 * `/feeds/listings.rss`, `/feeds/news.rss`, and `/caldav/events.ics`.
 */

import { compact, mapNotNullish } from "#fp";
import type { CoreListingFields } from "#routes/api/public-listing.ts";
import { inDateAndNameOrder } from "#shared/attendee-list-controls.ts";
import { isStandaloneBookable } from "#shared/listing-visibility.ts";
import { replacing } from "#shared/replacements.ts";
import { escapeXml } from "#shared/xml.ts";
import type {
  Group,
  GroupWithMembers,
  ListingWithCount,
  NewsPostSummary,
} from "#types";

/** Escape text for ICS (RFC 5545): backslash-escape special characters. */
const escapeIcs = replacing(
  [/\\/g, "\\\\"],
  [/;/g, "\\;"],
  [/,/g, "\\,"],
  [/\n/g, "\\n"],
);

/** Format a date string as an ICS UTC timestamp (`YYYYMMDDTHHMMSSZ`). */
const formatIcsDate = (dateStr: string): string =>
  new Date(dateStr)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** Format a date string as RFC 822 (for RSS `pubDate` and descriptions). */
const formatRfc822 = (dateStr: string): string =>
  new Date(dateStr).toUTCString();

/** Return the shared DTSTART/LOCATION lines for anything carrying a date and
 *  location — feed items and admin calendar events alike. */
const itemScheduleLines = (item: {
  date: string | null;
  location: string;
}): string[] =>
  compact([
    item.date ? `DTSTART:${formatIcsDate(item.date)}` : null,
    item.location ? `LOCATION:${escapeIcs(item.location)}` : null,
  ]);

/** Wrap a list of serialized VEVENT blocks in a VCALENDAR document. */
export const buildIcsCalendar = (
  title: string,
  events: readonly string[],
): string =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Chobble Tickets//EN",
    `X-WR-CALNAME:${escapeIcs(title)}`,
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");

/** Serialize one RFC 5545 VEVENT block with escaped text and optional fields. */
export const formatVEvent = (event: {
  date: string | null;
  description: string;
  dtstamp: string;
  location: string;
  summary: string;
  uid: string;
  url: string;
}): string =>
  [
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${formatIcsDate(event.dtstamp)}`,
    `SUMMARY:${escapeIcs(event.summary)}`,
    `URL:${event.url}`,
    ...(event.description
      ? [`DESCRIPTION:${escapeIcs(event.description)}`]
      : []),
    ...itemScheduleLines(event),
    "END:VEVENT",
  ].join("\r\n");

/** One syndicated item — a standalone listing or a public bookable group/package
 *  linking to its `/ticket/<slug>` page. */
type FeedItem = CoreListingFields & {
  dtstamp: string;
  location: string;
  pubDate: string | null;
  uid: string;
};

/** Feed context: syndicated items, effective domain, and site title. */
type FeedData = {
  domain: string;
  items: FeedItem[];
  title: string;
};

/** One public group alongside its pre-filtered open, non-purchase-only members. */
type FeedGroupCandidate = GroupWithMembers & {
  openMembers: ListingWithCount[];
};

/** Pre-loaded catalog and classification facts used to build feed items. */
interface FeedInputs {
  candidateGroups: readonly FeedGroupCandidate[];
  childIds: ReadonlySet<number>;
  listings: readonly ListingWithCount[];
  nonStandaloneChildIds: ReadonlySet<number>;
  soldOutParentIds: ReadonlySet<number>;
}

const listingFeedItem = (listing: ListingWithCount): FeedItem => ({
  date: listing.date || null,
  description: listing.description,
  dtstamp: listing.created,
  location: listing.location,
  name: listing.name,
  pubDate: listing.created,
  slug: listing.slug,
  uid: `listing-${listing.id}`,
});

/** Return the newest creation timestamp across a non-empty member list. */
const newestCreated = (members: readonly ListingWithCount[]): string =>
  new Date(
    Math.max(...members.map((member) => Date.parse(member.created))),
  ).toISOString();

/** Derive date, location, and description for a syndicated group from its
 *  eligible open members. Concealed packages keep only their own description.
 *  Other groups prefer non-hidden members and fall back to buyer-visible open
 *  members when every open member is hidden. */
const groupMetadata = (
  group: Group,
  eligible: ListingWithCount[],
): Pick<FeedItem, "date" | "description" | "location"> => {
  if (group.isPackage && group.hidePackageListings) {
    return { date: null, description: group.description, location: "" };
  }
  const publicMembers = eligible.filter((member) => !member.hidden);
  const ordered = inDateAndNameOrder(
    publicMembers.length > 0 ? publicMembers : eligible,
  );
  const firstDated = ordered.find((member) => member.date !== "");
  const firstLocated = ordered.find((member) => member.location !== "");
  const firstDescribed = ordered.find((member) => member.description !== "");
  return {
    date: firstDated ? firstDated.date : null,
    description: group.description || (firstDescribed?.description ?? ""),
    location: firstLocated?.location ?? "",
  };
};

const groupFeedItem = (
  group: Group,
  eligible: ListingWithCount[],
): FeedItem => ({
  ...groupMetadata(group, eligible),
  dtstamp: newestCreated(eligible),
  name: group.name,
  pubDate: null,
  slug: group.slug,
  uid: `${group.isPackage ? "package" : "group"}-${group.id}`,
});

const eligibleGroupMembers = (
  { group, openMembers }: FeedGroupCandidate,
  childIds: ReadonlySet<number>,
  soldOutParentIds: ReadonlySet<number>,
): ListingWithCount[] =>
  group.isPackage
    ? openMembers
    : openMembers.filter(
        (member) =>
          !childIds.has(member.id) && !soldOutParentIds.has(member.id),
      );

/** Build syndicated feed items: standalone open listings not covered by a
 *  syndicated public group, followed by each syndicated public group. */
export const buildFeedItems = ({
  candidateGroups,
  childIds,
  listings,
  nonStandaloneChildIds,
  soldOutParentIds,
}: FeedInputs): FeedItem[] => {
  const syndicatedGroups = mapNotNullish((candidate: FeedGroupCandidate) => {
    const eligible = eligibleGroupMembers(
      candidate,
      childIds,
      soldOutParentIds,
    );
    return eligible.length === 0 ? null : { candidate, eligible };
  })(candidateGroups);
  const syndicatedMemberIds = new Set(
    syndicatedGroups.flatMap(({ candidate }) =>
      candidate.members.map((member) => member.id),
    ),
  );
  const bookableStandalone = isStandaloneBookable(
    nonStandaloneChildIds,
    soldOutParentIds,
  );
  const standaloneItems = listings
    .filter(
      (listing) =>
        bookableStandalone(listing) && !syndicatedMemberIds.has(listing.id),
    )
    .map(listingFeedItem);
  const groupItems = syndicatedGroups.map(({ candidate, eligible }) =>
    groupFeedItem(candidate.group, eligible),
  );
  return [...standaloneItems, ...groupItems];
};

/** Build the full ICS calendar document for public listings and groups. */
export const buildIcs = ({ items, domain, title }: FeedData): string =>
  buildIcsCalendar(
    title,
    items.map((item) =>
      formatVEvent({
        date: item.date,
        description: item.description,
        dtstamp: item.dtstamp,
        location: item.location,
        summary: item.name,
        uid: `${item.uid}@${domain}`,
        url: `https://${domain}/ticket/${item.slug}`,
      }),
    ),
  );

/** Build a rich description for RSS items, including date and location. */
const buildRssDescription = (item: FeedItem): string =>
  compact([
    item.description || null,
    item.date ? `Date: ${formatRfc822(item.date)}` : null,
    item.location ? `Location: ${item.location}` : null,
  ]).join("\n");

/** One `<item>` of any RSS channel — listings and news share this shape. */
type RssItem = {
  title: string;
  link: string;
  description: string;
  pubDate: string | null;
};

/** Build a single RSS item. */
const buildRssItem = (item: RssItem): string =>
  [
    "    <item>",
    `      <title>${escapeXml(item.title)}</title>`,
    `      <link>${item.link}</link>`,
    `      <guid isPermaLink="true">${item.link}</guid>`,
    `      <description>${escapeXml(item.description)}</description>`,
    ...(item.pubDate
      ? [`      <pubDate>${formatRfc822(item.pubDate)}</pubDate>`]
      : []),
    "    </item>",
  ].join("\n");

/** Build a full RSS document from its channel header and items. */
const buildRssDocument = (
  channel: { title: string; link: string; description: string },
  items: RssItem[],
): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(channel.title)}</title>`,
    `    <link>${channel.link}</link>`,
    `    <description>${escapeXml(channel.description)}</description>`,
    ...items.map(buildRssItem),
    "  </channel>",
    "</rss>",
  ].join("\n");

/** The listings RSS document: every syndicated listing or group as an item. */
export const buildRss = ({
  items: feedItems,
  domain,
  title,
}: FeedData): string =>
  buildRssDocument(
    {
      description: `Listings from ${title}`,
      link: `https://${domain}/listings`,
      title,
    },
    feedItems.map((item) => ({
      description: buildRssDescription(item),
      link: `https://${domain}/ticket/${item.slug}`,
      pubDate: item.pubDate,
      title: item.name,
    })),
  );

/** The news RSS document: every post, newest first, linking to `/news/:slug`
 *  with the plain-text snippet as the description. */
export const buildNewsRss = (
  posts: readonly NewsPostSummary[],
  domain: string,
  title: string,
): string =>
  buildRssDocument(
    {
      description: `News from ${title}`,
      link: `https://${domain}/news`,
      title,
    },
    posts.map((post) => ({
      description: post.snippet,
      link: `https://${domain}/news/${post.slug}`,
      pubDate: post.created,
      title: post.name,
    })),
  );
