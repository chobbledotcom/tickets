// effects: pure
/**
 * Pure feed assembly and ICS/RSS serialization for `/feeds/listings.ics`,
 * `/feeds/listings.rss`, `/feeds/news.rss`, and `/caldav/events.ics`.
 */

import { settingsRead } from "#db/settings/read.ts";
import type { CoreListingFields } from "#features/api/public-listing.ts";
import type { Holiday } from "#features/holidays/db.ts";
import { compact, mapNotNullish } from "#fp";
import { t } from "#i18n";
import { inDateAndNameOrder } from "#shared/attendees/list-controls.ts";
import {
  groupSortKey,
  listingSortKey,
  sortWithCatalogKeys,
  visibleGroupMembers,
} from "#shared/catalog-order.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { isStandaloneBookable } from "#shared/listings/visibility.ts";
import { PUBLIC_PAGES } from "#shared/public/pages.ts";
import { replacing } from "#shared/replacements.ts";
import { formatDatetimeInTz } from "#shared/timezone/index.ts";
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
  [/\r\n?|\n/g, "\\n"],
);

/** Format a date string as an ICS UTC timestamp (`YYYYMMDDTHHMMSSZ`). */
const formatIcsDate = (dateStr: string): string =>
  new Date(dateStr)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/** Format a date string as RFC 822 UTC (required for RSS `<pubDate>`). */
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
  location: string;
  published: string;
  uid: string;
};

/** Shared feed context: syndicated items and site title. */
type IcsFeedData = {
  items: FeedItem[];
  title: string;
};

/** Listings RSS context: shared feed data plus channel link mode. */
type RssFeedData = IcsFeedData & {
  listingsPageServes: boolean;
};

/** One public group alongside its pre-filtered open, non-purchase-only members. */
type FeedGroupCandidate = GroupWithMembers & {
  openMembers: ListingWithCount[];
};

/** Pre-loaded catalog and classification facts used to build feed items. */
interface FeedInputs {
  candidateGroups: readonly FeedGroupCandidate[];
  childIds: ReadonlySet<number>;
  holidays: Holiday[];
  listings: readonly ListingWithCount[];
  nonStandaloneChildIds: ReadonlySet<number>;
  soldOutParentIds: ReadonlySet<number>;
}

const listingFeedItem = (listing: ListingWithCount): FeedItem => ({
  date: listing.date || null,
  description: listing.description,
  location: listing.location,
  name: listing.name,
  published: listing.created,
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
  const considered = visibleGroupMembers(group, eligible);
  if (considered.length === 0) {
    return { date: null, description: group.description, location: "" };
  }
  const ordered = inDateAndNameOrder(considered);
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
  name: group.name,
  published: newestCreated(eligible),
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
 *  syndicated public group alongside each syndicated public group, interleaved
 *  in the unified catalog order. */
export const buildFeedItems = ({
  candidateGroups,
  childIds,
  holidays,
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
  const standaloneEntries = listings
    .filter(
      (listing) =>
        bookableStandalone(listing) && !syndicatedMemberIds.has(listing.id),
    )
    .map((listing) => ({
      item: listingFeedItem(listing),
      key: listingSortKey(listing, holidays),
    }));
  const groupEntries = syndicatedGroups.map(({ candidate, eligible }) => ({
    item: groupFeedItem(candidate.group, eligible),
    key: groupSortKey(candidate.group, eligible, holidays),
  }));
  return sortWithCatalogKeys([...standaloneEntries, ...groupEntries]);
};

/** Build the full ICS calendar document for public listings and groups. */
export const buildIcs = ({ items, title }: IcsFeedData): string => {
  const domain = getEffectiveDomain();
  return buildIcsCalendar(
    title,
    items.map((item) =>
      formatVEvent({
        date: item.date,
        description: item.description,
        dtstamp: item.published,
        location: item.location,
        summary: item.name,
        uid: `${item.uid}@${domain}`,
        url: `https://${domain}/ticket/${item.slug}`,
      }),
    ),
  );
};

/** Build a plain-text description for RSS items, including date in site
 *  timezone and location when present. */
const buildRssDescription = (item: FeedItem): string =>
  compact([
    item.description || null,
    item.date
      ? t("feeds.item_date", {
          date: formatDatetimeInTz(item.date, settingsRead.timezone),
        })
      : null,
    item.location
      ? t("feeds.item_location", { location: item.location })
      : null,
  ]).join("\n");

/** One `<item>` of any RSS channel — listings and news share this shape. */
type RssItem = {
  description: string;
  link: string;
  pubDate: string;
  title: string;
};

/** Build a single RSS item. */
const buildRssItem =
  (origin: string) =>
  (item: RssItem): string => {
    const escapedLink = escapeXml(`${origin}${item.link}`);
    return [
      "    <item>",
      `      <title>${escapeXml(item.title)}</title>`,
      `      <link>${escapedLink}</link>`,
      `      <guid isPermaLink="true">${escapedLink}</guid>`,
      `      <description>${escapeXml(item.description)}</description>`,
      `      <pubDate>${formatRfc822(item.pubDate)}</pubDate>`,
      "    </item>",
    ].join("\n");
  };

/** Build a full RSS 2.0 document with Atom self-link and XML-escaped fields. */
const buildRssDocument = (
  channel: {
    description: string;
    link: string;
    selfLink: string;
    title: string;
  },
  items: RssItem[],
): string => {
  const origin = `https://${getEffectiveDomain()}`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(channel.title)}</title>`,
    `    <link>${escapeXml(`${origin}${channel.link}`)}</link>`,
    `    <description>${escapeXml(channel.description)}</description>`,
    `    <atom:link href="${escapeXml(`${origin}${channel.selfLink}`)}" rel="self" type="application/rss+xml" />`,
    ...items.map(buildRssItem(origin)),
    "  </channel>",
    "</rss>",
  ].join("\n");
};

/** The listings RSS document: every syndicated listing or group as an item. */
export const buildRss = ({
  items: feedItems,
  listingsPageServes,
  title,
}: RssFeedData): string =>
  buildRssDocument(
    {
      description: t("feeds.listings_description", { title }),
      link: listingsPageServes
        ? PUBLIC_PAGES.listings.path
        : PUBLIC_PAGES.home.path,
      selfLink: PUBLIC_PAGES.listingsRss.path,
      title,
    },
    feedItems.map((item) => ({
      description: buildRssDescription(item),
      link: `/ticket/${item.slug}`,
      pubDate: item.published,
      title: item.name,
    })),
  );

/** The news RSS document: every post, newest first, linking to `/news/:slug`
 *  with the plain-text snippet as the description. */
export const buildNewsRss = (
  posts: readonly NewsPostSummary[],
  title: string,
): string =>
  buildRssDocument(
    {
      description: t("feeds.news_description", { title }),
      link: PUBLIC_PAGES.news.path,
      selfLink: PUBLIC_PAGES.newsRss.path,
      title,
    },
    posts.map((post) => ({
      description: post.snippet,
      link: `/news/${post.slug}`,
      pubDate: post.created,
      title: post.name,
    })),
  );
