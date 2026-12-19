import type { AdminDestinationDef } from "#shared/admin-surface/definitions.ts";
import {
  type AdminDestinationId,
  adminDestination,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import type { App } from "#test/blackbox/driver.ts";
import { addBooking, addListing } from "#test/blackbox/seed.ts";
import { openSessionApi } from "#test/blackbox/settings.ts";
import {
  type SeededSubjects,
  seedNews,
  seedReview,
  seedSitePage,
} from "#test/blackbox/shop-subjects.ts";
import { createTestBuiltSite } from "#test-utils/db-helpers/built-sites.ts";

export const hostFeatures = (enabled: boolean) => ({
  ADMIN_EMAIL_ADDRESS: enabled ? "admin@example.com" : undefined,
  BUNNY_API_KEY: enabled ? "test-key" : undefined,
  BUNNY_DNS_SUBDOMAIN_SUFFIX: enabled ? ".example.com" : undefined,
  BUNNY_DNS_ZONE_ID: enabled ? "123" : undefined,
  BUNNY_SCRIPT_ID: undefined,
  CAN_BUILD_SITES: enabled ? "true" : undefined,
  STORAGE_ZONE_KEY: enabled ? "test-key" : undefined,
  STORAGE_ZONE_NAME: enabled ? "test-zone" : undefined,
});

/** A wildcard also matches POST-only names. Only real tabs get a GET here. */
export const tabsFor = (record: number, ...ids: AdminDestinationId[]) =>
  ids.map((id) => ({
    destination: adminDestination(id),
    path: adminRecordPath(id, record),
  }));

export const switchableTabs = (
  listing: number,
  agent: number,
  site: number,
  news: number,
  page: number,
  attendee: number,
) => [
  ...tabsFor(attendee, "attendeeStock"),
  ...tabsFor(listing, "listingAttributes", "listingQuestions", "listingStock"),
  ...tabsFor(agent, "userAgents"),
  ...tabsFor(site, "builtSiteEdit", "builtSiteSupportMessage"),
  ...tabsFor(news, "newsEdit", "newsActions", "newsImages"),
  ...tabsFor(
    page,
    "sitePageEdit",
    "sitePageActions",
    "sitePageImages",
    "sitePageItems",
  ),
];

type LockedRecords = Pick<
  SeededSubjects,
  "categoryId" | "modifierId" | "stockItemId" | "stockLocationId"
>;

export const lockedTabs = (records: LockedRecords) => [
  ...tabsFor(records.categoryId, "categoryEdit"),
  ...tabsFor(records.modifierId, "modifierEdit"),
  ...tabsFor(
    records.stockItemId,
    "stockItemEdit",
    "stockItemImages",
    "stockItemAttributes",
  ),
  ...tabsFor(
    records.stockLocationId,
    "stockLocationEdit",
    "stockLocationImages",
    "stockLocationAttributes",
  ),
];

/** A cookie session leaves API keys free to switch off. */
export const featureFixtures = async (app: App, agent: number) => {
  const api = await openSessionApi(app);
  const listing = await addListing(api, { max_attendees: 10, name: "Show" });
  const site = await createTestBuiltSite();
  const news = await seedNews(app, "News");
  const page = await seedSitePage(api, "Welcome", "welcome");
  const review = await seedReview(api);
  const attendee = await addBooking(api, listing, { name: "Lee" });
  const real = switchableTabs(listing.id, agent, site.id, news, page, attendee);
  const locked = lockedTabs({
    categoryId: 1,
    modifierId: 1,
    stockItemId: 1,
    stockLocationId: 1,
  });
  const pages = [
    ...real,
    ...tabsFor(review, "reviewEdit", "reviewDelete"),
    ...tabsFor(news, "newsDelete"),
    ...tabsFor(page, "sitePageDelete"),
  ];
  return {
    paths: new Map(
      pages.map(({ destination, path }) => [destination.id, path]),
    ),
    tabs: new Set(
      [...real, ...locked].map(({ destination }) => destination.id),
    ),
  };
};

/** A positive control must reach a page, not a missing row. Separate cases
 * exercise the writes that need a specific record or form payload. */
export const enabledStatus = (
  destination: AdminDestinationDef,
  method: string,
  record: string | undefined,
): number | null => {
  if (record === undefined && destination.pattern.includes(":")) return null;
  if (method === "GET") return 200;
  return [
    "deliveriesMark",
    "listingAttributes",
    "listingQuestions",
    "userAgents",
  ].includes(destination.id)
    ? 302
    : null;
};
