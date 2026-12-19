/**
 * Shared black-box record seeders for cross-cutting suites: delete
 * confirmation, record labels, ordered lists, item images, read-only pages,
 * admin API contracts, and record notes. Every seeder goes through the public
 * admin API or admin HTML form surface.
 */

import { PREVIEW_REVIEW } from "#scripts/preview/fixtures.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import {
  addedThrough,
  addShopRecords,
  childId,
  createdId,
  openApi,
  type SeededListing,
  type Shop,
} from "#test/blackbox/seed.ts";
import { addPool } from "#test/blackbox/stock/pools.ts";

/** Add a record through the form of its create page and return its id. */
export const addThroughForm = (
  app: App,
  list: string,
  fields: Record<string, string>,
): Promise<number> =>
  addedThrough(app, list, () => app.submit(`${list}/new`, fields, list));

export const seedApiKey = (app: App, name: string): Promise<number> =>
  addedThrough(app, "/admin/api-keys", () => openApi(app, name));

export const seedAttribute = (api: Api, name: string): Promise<number> =>
  createdId(api, "/api/admin/attributes", "attribute", { name });

export const seedAttributeOption = (
  api: Api,
  attributeId: number,
  text: string,
): Promise<number> =>
  childId(
    api,
    `/api/admin/attributes/${attributeId}/options`,
    "attribute",
    "options",
    { text },
  );

export const seedQuestion = (api: Api, text: string): Promise<number> =>
  createdId(api, "/api/admin/questions", "question", {
    display_type: "radio",
    text,
  });

export const seedAnswer = (
  api: Api,
  questionId: number,
  text: string,
): Promise<number> =>
  childId(
    api,
    `/api/admin/questions/${questionId}/answers`,
    "question",
    "answers",
    { text },
  );

export const seedSitePage = (
  api: Api,
  name: string,
  slug: string,
): Promise<number> =>
  createdId(api, "/api/admin/site-pages", "page", { name, slug });

export const seedExternalSource = (api: Api, name: string): Promise<number> =>
  createdId(api, "/api/admin/external-sources", "source", {
    name,
    url_pattern: "https://carrier.example/{external_id}",
  });

export const seedExternalLink = (
  api: Api,
  sourceId: number,
  listingId: number,
  externalId: string,
): Promise<number> =>
  createdId(api, `/api/admin/external-sources/${sourceId}/links`, "link", {
    external_id: externalId,
    link_id: listingId,
    link_type: "listing",
  });

export const seedRedirect = (
  api: Api,
  fromPath: string,
  toUrl: string,
): Promise<number> =>
  createdId(api, "/api/admin/redirects", "redirect", {
    from_path: fromPath,
    to_url: toUrl,
  });

export const seedStatus = (api: Api, name: string): Promise<number> =>
  createdId(api, "/api/admin/attendee-statuses", "status", { name });

export const seedHoliday = (api: Api, name: string): Promise<number> =>
  createdId(api, "/api/admin/holidays", "holiday", {
    end_date: "2030-12-26",
    name,
    start_date: "2030-12-25",
  });

export const seedCategory = (api: Api, name: string): Promise<number> =>
  createdId(api, "/api/admin/categories", "category", { name });

export const seedStockLocation = (
  api: Api,
  code: string,
  name: string,
): Promise<number> =>
  createdId(api, "/api/admin/stock-locations", "location", {
    code,
    kind: "bin",
    name,
  });

export const seedStockItem = (
  api: Api,
  locationId: number,
  sku: string,
  name: string,
): Promise<number> =>
  createdId(api, "/api/admin/stock-items", "item", {
    location_id: locationId,
    name,
    sku,
  });

export const seedLogisticsAgent = (app: App, name: string): Promise<number> =>
  addedThrough(app, "/admin/logistics", () =>
    app.submit("/admin/logistics", { name }, "/admin/logistics"),
  );

export const seedNews = (app: App, name: string): Promise<number> =>
  addThroughForm(app, "/admin/site/news", { name });

export const seedModifier = (app: App, name: string): Promise<number> =>
  addThroughForm(app, "/admin/modifiers", { calcValue: "10", name });

export const seedUser = (
  app: App,
  username: string,
  adminLevel: string,
): Promise<number> =>
  addThroughForm(app, "/admin/users", { adminLevel, username });

export const seedReview = (api: Api): Promise<number> =>
  createdId(api, "/api/admin/reviews", "review", {
    date: PREVIEW_REVIEW.date,
    name: PREVIEW_REVIEW.name,
    rating: PREVIEW_REVIEW.rating,
    text: PREVIEW_REVIEW.text,
    url: PREVIEW_REVIEW.url,
  });

/** Every core record kind seeded in a single shop. */
export interface SeededSubjects {
  answerId: number;
  attendeeId: number;
  attributeId: number;
  categoryId: number;
  groupId: number;
  holidayId: number;
  keyId: number;
  linkId: number;
  listing: SeededListing;
  logisticsAgentId: number;
  modifierId: number;
  newsId: number;
  optionId: number;
  pageId: number;
  questionId: number;
  redirectId: number;
  reviewId: number;
  sourceId: number;
  statusId: number;
  stockItemId: number;
  stockLocationId: number;
  stockPoolId: number;
  userId: number;
}

/** Seed one record of every core kind in `shop`. */
export const seedAllSubjects = async ({
  api,
  app,
}: Shop): Promise<SeededSubjects> => {
  const keyId = await seedApiKey(app, "Robot key");
  const { attendeeId, groupId, listing } = await addShopRecords(api);
  const attributeId = await seedAttribute(api, "Size");
  const optionId = await seedAttributeOption(api, attributeId, "Large");
  const questionId = await seedQuestion(api, "Diet?");
  const answerId = await seedAnswer(api, questionId, "Vegan");
  const pageId = await seedSitePage(api, "About Us", "about-us");
  const sourceId = await seedExternalSource(api, "Carrier");
  const linkId = await seedExternalLink(api, sourceId, listing.id, "INV-1");
  const redirectId = await seedRedirect(api, "/old-page", "/new-page");
  const statusId = await seedStatus(api, "VIP");
  const holidayId = await seedHoliday(api, "Winter Break");
  const categoryId = await seedCategory(api, "Shows");
  const stockLocationId = await seedStockLocation(api, "A1", "Shelf A1");
  const stockItemId = await seedStockItem(
    api,
    stockLocationId,
    "SKU-1",
    "Tent",
  );
  const logisticsAgentId = await seedLogisticsAgent(app, "Van Dan");
  const modifierId = await seedModifier(app, "Early bird");
  const reviewId = await seedReview(api);
  const userId = await seedUser(app, "sam", "manager");
  const newsId = await seedNews(app, "Launch Day");
  return {
    answerId,
    attendeeId,
    attributeId,
    categoryId,
    groupId,
    holidayId,
    keyId,
    linkId,
    listing,
    logisticsAgentId,
    modifierId,
    newsId,
    optionId,
    pageId,
    questionId,
    redirectId,
    reviewId,
    sourceId,
    statusId,
    stockItemId,
    stockLocationId,
    stockPoolId: (await addPool(api, "Festival tents")).id,
    userId,
  };
};
