/**
 * Pure unit tests for feed assembly and ICS/RSS serialization
 * (`src/features/feeds/syndication.ts`).
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  buildFeedItems,
  buildIcs,
  buildIcsCalendar,
  buildNewsRss,
  buildRss,
  formatVEvent,
} from "#features/feeds/syndication.ts";
import { testGroup, testListingWithCount } from "#test-utils/factories.ts";

type BuildFeedInputs = Parameters<typeof buildFeedItems>[0];

const emptyInputs = (
  overrides: Partial<BuildFeedInputs> = {},
): BuildFeedInputs => ({
  candidateGroups: [],
  childIds: new Set(),
  holidays: [],
  listings: [],
  nonStandaloneChildIds: new Set(),
  soldOutParentIds: new Set(),
  ...overrides,
});

describe("buildFeedItems", () => {
  it("keeps standalone listings, excludes children/sold-out/syndicated members, and interleaves groups in catalog order", () => {
    const standalone = testListingWithCount({
      created: "2026-05-01T10:00:00.000Z",
      date: "2026-06-15T18:00:00.000Z",
      description: "Solo show",
      id: 1,
      location: "Studio",
      name: "Solo",
      slug: "solo",
    });
    const child = testListingWithCount({ id: 2, name: "Child", slug: "child" });
    const soldOutParent = testListingWithCount({
      id: 3,
      name: "Sold-out parent",
      slug: "sold-out",
    });
    const groupedMember = testListingWithCount({
      created: "2026-05-02T12:00:00.000Z",
      date: "2026-06-12T19:30:00.000Z",
      description: "Tier description",
      id: 4,
      location: "Main Hall",
      name: "Normal",
      slug: "normal",
    });
    const group = testGroup({
      description: "",
      id: 10,
      name: "Folk Night",
      slug: "folk-night",
    });

    const items = buildFeedItems(
      emptyInputs({
        candidateGroups: [
          { group, members: [groupedMember], openMembers: [groupedMember] },
        ],
        listings: [standalone, child, soldOutParent, groupedMember],
        nonStandaloneChildIds: new Set([child.id]),
        soldOutParentIds: new Set([soldOutParent.id]),
      }),
    );

    // Folk Night (Jun 12) sorts before Solo (Jun 15) in chronological catalog order.
    expect(items).toEqual([
      {
        date: "2026-06-12T19:30:00.000Z",
        description: "Tier description",
        location: "Main Hall",
        name: "Folk Night",
        published: "2026-05-02T12:00:00.000Z",
        slug: "folk-night",
        uid: "group-10",
      },
      {
        date: "2026-06-15T18:00:00.000Z",
        description: "Solo show",
        location: "Studio",
        name: "Solo",
        published: "2026-05-01T10:00:00.000Z",
        slug: "solo",
        uid: "listing-1",
      },
    ]);
  });

  it("drops a regular group whose open members are all children or sold-out parents, while packages keep their open members", () => {
    const childMember = testListingWithCount({
      created: "2026-05-01T10:00:00.000Z",
      id: 1,
      name: "Child tier",
      slug: "child-tier",
    });
    const soldOutMember = testListingWithCount({
      created: "2026-05-01T10:00:00.000Z",
      id: 2,
      name: "Sold out tier",
      slug: "sold-out-tier",
    });
    const regularChildOnly = testGroup({
      id: 10,
      name: "Child-only regular",
      slug: "child-only",
    });
    const regularSoldOutOnly = testGroup({
      id: 11,
      name: "Sold-out regular",
      slug: "sold-out-regular",
    });
    const pkgWithChildId = testGroup({
      id: 12,
      isPackage: true,
      name: "Bundle",
      slug: "bundle",
    });

    const items = buildFeedItems(
      emptyInputs({
        candidateGroups: [
          {
            group: regularChildOnly,
            members: [childMember],
            openMembers: [childMember],
          },
          {
            group: regularSoldOutOnly,
            members: [soldOutMember],
            openMembers: [soldOutMember],
          },
          {
            group: pkgWithChildId,
            members: [childMember],
            openMembers: [childMember],
          },
        ],
        childIds: new Set([childMember.id]),
        soldOutParentIds: new Set([soldOutMember.id]),
      }),
    );

    expect(items.map((item) => item.uid)).toEqual(["package-12"]);
  });

  it("picks newest created timestamp regardless of member input order and preserves group description over member fallback", () => {
    const older = testListingWithCount({
      created: "2026-05-01T08:00:00.000Z",
      date: "2026-07-01T20:45:00.000Z",
      description: "Raffle desc",
      id: 1,
      location: "Bar",
      name: "Raffle",
    });
    const newer = testListingWithCount({
      created: "2026-05-05T15:30:00.000Z",
      date: "2026-07-01T19:30:00.000Z",
      description: "Doors desc",
      id: 2,
      location: "Main Room",
      name: "Doors",
    });
    // Non-package group with hidePackageListings still derives metadata because
    // concealment applies only to packages.
    const group = testGroup({
      description: "Own group description",
      hidePackageListings: true,
      id: 20,
      isPackage: false,
      name: "Regular",
      slug: "regular",
    });

    const items = buildFeedItems(
      emptyInputs({
        candidateGroups: [
          { group, members: [older, newer], openMembers: [older, newer] },
        ],
      }),
    );

    expect(items).toEqual([
      {
        date: "2026-07-01T19:30:00.000Z",
        description: "Own group description",
        location: "Main Room",
        name: "Regular",
        published: "2026-05-05T15:30:00.000Z",
        slug: "regular",
        uid: "group-20",
      },
    ]);
  });

  it("keeps concealed packages free of member metadata and leaves undated groups with null date and empty location/description", () => {
    const richMember = testListingWithCount({
      created: "2026-05-03T09:00:00.000Z",
      date: "2026-07-10T18:00:00.000Z",
      description: "Private member text",
      id: 1,
      location: "Private hall",
      name: "Rich",
    });
    const bareMember = testListingWithCount({
      created: "2026-05-04T09:00:00.000Z",
      date: "",
      description: "",
      hidden: true,
      id: 2,
      location: "",
      name: "Bare",
    });
    const concealedPkg = testGroup({
      description: "Bundle summary",
      hidePackageListings: true,
      id: 30,
      isPackage: true,
      name: "Concealed",
      slug: "concealed",
    });
    const bareGroup = testGroup({
      description: "",
      id: 31,
      name: "Bare group",
      slug: "bare-group",
    });

    const items = buildFeedItems(
      emptyInputs({
        candidateGroups: [
          {
            group: concealedPkg,
            members: [richMember],
            openMembers: [richMember],
          },
          {
            group: bareGroup,
            members: [bareMember],
            openMembers: [bareMember],
          },
        ],
      }),
    );

    expect(items).toEqual([
      {
        date: null,
        description: "",
        location: "",
        name: "Bare group",
        published: "2026-05-04T09:00:00.000Z",
        slug: "bare-group",
        uid: "group-31",
      },
      {
        date: null,
        description: "Bundle summary",
        location: "",
        name: "Concealed",
        published: "2026-05-03T09:00:00.000Z",
        slug: "concealed",
        uid: "package-30",
      },
    ]);
  });

  it("prefers non-hidden open members over hidden members when deriving metadata", () => {
    const hiddenEarlier = testListingWithCount({
      created: "2026-05-02T00:00:00.000Z",
      date: "2026-07-01T17:00:00.000Z",
      description: "Hidden earlier",
      hidden: true,
      id: 1,
      location: "Hidden lounge",
      name: "Hidden VIP",
    });
    const publicBareEarlier = testListingWithCount({
      created: "2026-05-01T00:00:00.000Z",
      date: "2026-07-01T18:00:00.000Z",
      description: "",
      hidden: false,
      id: 2,
      location: "",
      name: "A Bare",
    });
    const publicLater = testListingWithCount({
      created: "2026-05-01T00:00:00.000Z",
      date: "2026-07-01T19:00:00.000Z",
      description: "Public doors",
      hidden: false,
      id: 3,
      location: "Public hall",
      name: "General",
    });
    const group = testGroup({ id: 40, name: "Mixed", slug: "mixed" });

    const [item] = buildFeedItems(
      emptyInputs({
        candidateGroups: [
          {
            group,
            members: [hiddenEarlier, publicBareEarlier, publicLater],
            openMembers: [hiddenEarlier, publicBareEarlier, publicLater],
          },
        ],
      }),
    );

    expect(item).toEqual({
      date: "2026-07-01T18:00:00.000Z",
      description: "Public doors",
      location: "Public hall",
      name: "Mixed",
      published: "2026-05-02T00:00:00.000Z",
      slug: "mixed",
      uid: "group-40",
    });
  });
});

describe("ICS and RSS formatting", () => {
  it("escapes all iCalendar reserved characters in formatVEvent (backslash first, every occurrence)", () => {
    const vevent = formatVEvent({
      date: "2026-06-15T14:00:00.000Z",
      description: "Line 1\r\nLine 2\rLine 3\nLine 4; a\\;b",
      dtstamp: "2026-05-01T10:00:00.000Z",
      location: "Hall, 1; Floor, 2",
      summary: "Rock\\Roll, Pop; Folk",
      uid: "event-1@example.com",
      url: "https://example.com/ticket/rock",
    });
    expect(vevent).toBe(
      [
        "BEGIN:VEVENT",
        "UID:event-1@example.com",
        "DTSTAMP:20260501T100000Z",
        "SUMMARY:Rock\\\\Roll\\, Pop\\; Folk",
        "URL:https://example.com/ticket/rock",
        "DESCRIPTION:Line 1\\nLine 2\\nLine 3\\nLine 4\\; a\\\\\\;b",
        "DTSTART:20260615T140000Z",
        "LOCATION:Hall\\, 1\\; Floor\\, 2",
        "END:VEVENT",
      ].join("\r\n"),
    );
  });

  it("wraps events in a VCALENDAR document and omits empty optional lines", () => {
    expect(buildIcsCalendar("My, Cal", [])).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Chobble Tickets//EN",
        "X-WR-CALNAME:My\\, Cal",
        "END:VCALENDAR",
      ].join("\r\n"),
    );

    const ics = buildIcs({
      domain: "example.com",
      items: [
        {
          date: null,
          description: "",
          location: "",
          name: "Plain",
          published: "2026-05-01T10:00:00.000Z",
          slug: "plain",
          uid: "group-1",
        },
      ],
      title: "Site",
    });
    expect(ics).toBe(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Chobble Tickets//EN",
        "X-WR-CALNAME:Site",
        "BEGIN:VEVENT",
        "UID:group-1@example.com",
        "DTSTAMP:20260501T100000Z",
        "SUMMARY:Plain",
        "URL:https://example.com/ticket/plain",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
  });

  it("renders listings RSS with Atom self-link, site timezone date, pubDate, categories fallback link, and XML escaping", () => {
    const rss = buildRss({
      domain: "example.com",
      items: [
        {
          date: "2026-06-15T14:00:00.000Z",
          description: "Show\u0007 text",
          location: "Hall",
          name: "Gig",
          published: "2026-05-01T10:00:00.000Z",
          slug: "gig&1",
          uid: "group-2",
        },
      ],
      listingsPageServes: true,
      timezone: "America/New_York",
      title: "Club",
    });
    expect(rss).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "  <channel>",
        "    <title>Club</title>",
        "    <link>https://example.com/listings</link>",
        "    <description>Listings from Club</description>",
        '    <atom:link href="https://example.com/feeds/listings.rss" rel="self" type="application/rss+xml" />',
        "    <item>",
        "      <title>Gig</title>",
        "      <link>https://example.com/ticket/gig&amp;1</link>",
        '      <guid isPermaLink="true">https://example.com/ticket/gig&amp;1</guid>',
        "      <description>Show text\nDate: Monday 15 June 2026 at 10:00 EDT\nLocation: Hall</description>",
        "      <pubDate>Fri, 01 May 2026 10:00:00 GMT</pubDate>",
        "    </item>",
        "  </channel>",
        "</rss>",
      ].join("\n"),
    );

    const homeLinkedRss = buildRss({
      domain: "a&b.example",
      items: [],
      listingsPageServes: false,
      timezone: "Europe/London",
      title: "Club",
    });
    expect(homeLinkedRss).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "  <channel>",
        "    <title>Club</title>",
        "    <link>https://a&amp;b.example/</link>",
        "    <description>Listings from Club</description>",
        '    <atom:link href="https://a&amp;b.example/feeds/listings.rss" rel="self" type="application/rss+xml" />',
        "  </channel>",
        "</rss>",
      ].join("\n"),
    );
  });

  it("renders news RSS with exact RSS 2.0 + Atom self-link structure", () => {
    const newsRss = buildNewsRss(
      [
        {
          created: "2026-05-01T10:00:00.000Z",
          id: 1,
          name: "Hello",
          slug: "hello",
          snippet: "Welcome",
        },
      ],
      "example.com",
      "Club",
    );
    expect(newsRss).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
        "  <channel>",
        "    <title>Club</title>",
        "    <link>https://example.com/news</link>",
        "    <description>News from Club</description>",
        '    <atom:link href="https://example.com/feeds/news.rss" rel="self" type="application/rss+xml" />',
        "    <item>",
        "      <title>Hello</title>",
        "      <link>https://example.com/news/hello</link>",
        '      <guid isPermaLink="true">https://example.com/news/hello</guid>',
        "      <description>Welcome</description>",
        "      <pubDate>Fri, 01 May 2026 10:00:00 GMT</pubDate>",
        "    </item>",
        "  </channel>",
        "</rss>",
      ].join("\n"),
    );
  });
});
