// effects: pure
/**
 * Pure feed assembly and ICS/RSS serialization for `/feeds/listings.ics`,
 * `/feeds/listings.rss`, and `/feeds/news.rss`.
 */

import { compact, map, mapNotNullish, pipe, requiredMapValue } from "#fp";
import type { CoreListingFields } from "#routes/api/public-listing.ts";
import { inDateAndNameOrder } from "#shared/attendee-list-controls.ts";
import { isStandaloneBookable } from "#shared/listing-visibility.ts";
import { replacing } from "#shared/replacements.ts";
import { itemAt } from "#shared/required-value.ts";
import { escapeXml } from "#shared/xml.ts";
import type {
  Group,
  GroupWithMembers,
  ListingWithCount,
  NewsPostSummary,
} from "#types";

/** Escape text for ICS (RFC 5545): backslash-escape special characters. */
export const escapeIcs = replacing(
  [/\\/g, "\\\\"],
  [/;/g, "\\;"],
  [/,/g, "\\,"],
  [/\n/g, "\\n"],
);

/** Format a date string as an ICS UTC timestamp (`YYYYMMDDTHHMMSSZ`). */
export const formatIcsDate = (dateStr: string): string =>
  new Date(dateStr)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** Format a date string as RFC 822 (for RSS `pubDate` and descriptions). */
const formatRfc822 = (dateStr: string): string =>
  new Date(dateStr).toUTCString();

/** Return the shared DTSTART/LOCATION lines for anything carrying a date and
 *  location — feed items and (via the admin calendar's VEVENTs) listings. */
export const itemScheduleLines = (item: {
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

/** One syndicated item — a standalone listing or a public bookable group/package
 *  linking to its `/ticket/<slug>` page. */
export type FeedItem = CoreListingFields & {
  dtstamp: string;
  location: string;
  pubDate: string | null;
  uid: string;
};

/** Feed context: syndicated items, effective domain, and site title. */
export type FeedData = {
  domain: string;
  items: FeedItem[];
  title: string;
};

/** Pre-loaded catalog and classification facts used to build feed items. */
export interface FeedInputs {
  childIds: ReadonlySet<number>;
  listings: readonly ListingWithCount[];
  nonStandaloneChildIds: ReadonlySet<number>;
  openMembersByGroupId: ReadonlyMap<number, readonly ListingWithCount[]>;
  publicGroups: readonly GroupWithMembers[];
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
const newestCreated = (members: readonly ListingWithCount[]): string => {
  const sorted = members
    .map((member) => member.created)
    .toSorted((left, right) => right.localeCompare(left));
  return itemAt(sorted, 0, "A syndicated group must have a member.");
};

/** Derive date, location, and description for a syndicated group from its
 *  eligible open members. Concealed packages keep only their own description.
 *  Other groups prefer non-hidden members and fall back to buyer-visible open
 *  members when every open member is hidden. */
const groupMetadata = (
  group: Group,
  eligible: readonly ListingWithCount[],
): Pick<FeedItem, "date" | "description" | "location"> => {
  if (group.isPackage && group.hidePackageListings) {
    return { date: null, description: group.description, location: "" };
  }
  const publicMembers = eligible.filter((member) => !member.hidden);
  const ordered = inDateAndNameOrder([
    ...(publicMembers.length > 0 ? publicMembers : eligible),
  ]);
  const firstDated = ordered.find((member) => member.date !== "");
  const firstLocated = ordered.find((member) => member.location !== "");
  const firstDescribed = ordered.find((member) => member.description !== "");
  return {
    date: firstDated?.date ?? null,
    description: group.description || (firstDescribed?.description ?? ""),
    location: firstLocated?.location ?? "",
  };
};

const groupFeedItem = (
  group: Group,
  eligible: readonly ListingWithCount[],
): FeedItem => ({
  ...groupMetadata(group, eligible),
  dtstamp: newestCreated(eligible),
  name: group.name,
  pubDate: null,
  slug: group.slug,
  uid: `${group.isPackage ? "package" : "group"}-${group.id}`,
});

const eligibleGroupMembers = (
  loaded: GroupWithMembers,
  openMembersByGroupId: ReadonlyMap<number, readonly ListingWithCount[]>,
  childIds: ReadonlySet<number>,
  soldOutParentIds: ReadonlySet<number>,
): readonly ListingWithCount[] => {
  const openMembers = requiredMapValue(openMembersByGroupId, loaded.group.id);
  return loaded.group.isPackage
    ? openMembers
    : openMembers.filter(
        (member) =>
          !childIds.has(member.id) && !soldOutParentIds.has(member.id),
      );
};

/** Build syndicated feed items: standalone open listings not covered by a
 *  syndicated public group, followed by each syndicated public group. */
export const buildFeedItems = ({
  childIds,
  listings,
  nonStandaloneChildIds,
  openMembersByGroupId,
  publicGroups,
  soldOutParentIds,
}: FeedInputs): FeedItem[] => {
  const syndicatedGroups = mapNotNullish((loaded: GroupWithMembers) => {
    const eligible = eligibleGroupMembers(
      loaded,
      openMembersByGroupId,
      childIds,
      soldOutParentIds,
    );
    return eligible.length === 0 ? null : { eligible, loaded };
  })(publicGroups);
  const syndicatedMemberIds = new Set(
    syndicatedGroups.flatMap(({ loaded }) =>
      loaded.members.map((member) => member.id),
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
  const groupItems = syndicatedGroups.map(({ eligible, loaded }) =>
    groupFeedItem(loaded.group, eligible),
  );
  return [...standaloneItems, ...groupItems];
};

const buildFeedEvent = (item: FeedItem, domain: string): string =>
  [
    "BEGIN:VEVENT",
    `UID:${item.uid}@${domain}`,
    `DTSTAMP:${formatIcsDate(item.dtstamp)}`,
    `SUMMARY:${escapeIcs(item.name)}`,
    `URL:https://${domain}/ticket/${item.slug}`,
    ...(item.description ? [`DESCRIPTION:${escapeIcs(item.description)}`] : []),
    ...itemScheduleLines(item),
    "END:VEVENT",
  ].join("\r\n");

/** Build the full ICS calendar document for public listings and groups. */
export const buildIcs = ({ items, domain, title }: FeedData): string =>
  buildIcsCalendar(
    title,
    items.map((item) => buildFeedEvent(item, domain)),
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
    ...pipe(map(buildRssItem))(items),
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
