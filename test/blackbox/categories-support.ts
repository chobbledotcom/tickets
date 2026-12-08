/** Shared black-box helpers for the category test suites. */

import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import {
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";

export const CATEGORIES = "/admin/categories";
export const NEW_CATEGORY = `${CATEGORIES}/new`;
export const LISTINGS_LINK = '<a href="/listings">Listings</a>';

/** The slug a category edit page shows. */
const slugOf = (html: string): string => {
  const input = requireValue(
    [...html.matchAll(/<input\b[^>]*>/gi)]
      .map(([tag]) => tag)
      .find((tag) => tag.includes('name="slug"')),
    "The category edit page shows no slug box.",
  );
  const match = requireValue(
    /\svalue="([^"]*)"/.exec(input),
    "The category slug box shows no value.",
  );
  return requireValue(match[1], "The category slug box shows no value.");
};

/** Create one category through its form. */
export const makeCategory = async (
  app: App,
  fields: Fields,
): Promise<{ id: number; page: Page; slug: string }> => {
  const made = await app.submit(NEW_CATEGORY, fields, CATEGORIES);
  expect(made.status).toBe(302);
  const location = requireValue(
    made.location,
    "Creating the category sent no redirect location.",
  );
  const match = requireValue(
    /\/admin\/categories\/(\d+)/.exec(location),
    `Unexpected category redirect: ${location}`,
  );
  const id = Number(match[1]);
  const page = await app.get(`${CATEGORIES}/${id}`);
  return { id, page, slug: slugOf(page.html) };
};

/** The category edit form on one category page. */
export const categoryEditForm = async (
  app: App,
  categoryId: number,
): Promise<{ action: string; page: Page; pagePath: string }> => {
  const pagePath = `${CATEGORIES}/${categoryId}`;
  return {
    action: `${pagePath}/edit`,
    page: await app.get(pagePath),
    pagePath,
  };
};

export const topLevel = (app: App, name: string, sortOrder: number) =>
  makeCategory(app, {
    name,
    parentCategoryId: "",
    sortOrder: String(sortOrder),
  });

export const childOf = (
  app: App,
  parentId: number,
  name: string,
  sortOrder: number,
) =>
  makeCategory(app, {
    name,
    parentCategoryId: String(parentId),
    sortOrder: String(sortOrder),
  });

export const assignListing = (
  app: App,
  listingId: number,
  categoryIds: number | readonly number[],
): Promise<Page> =>
  app.submit(`/admin/listing/${listingId}/edit`, {
    categoryIds: Array.isArray(categoryIds)
      ? categoryIds.map(String)
      : String(categoryIds),
  });

export const deleteCategory = (
  app: App,
  id: number,
  name: string,
): Promise<Page> =>
  app.submit(`${CATEGORIES}/${id}/delete`, { confirmIdentifier: name });

/** Save the public Listings link choice. */
export const setListingsMode = (app: App, mode: string): Promise<Page> =>
  app.submit(
    "/admin/site/listings",
    { publicListingsMode: mode },
    "/admin/site/listings/category-menu",
  );

export const openShop = async () => {
  const app = await loggedInWithFeatures();
  return { api: await openApi(app), app };
};

/** A shop with one top level category. */
export const shopWithCategory = async (name: string) => {
  const { api, app } = await openShop();
  return { api, app, category: await topLevel(app, name, 1) };
};

export const addTicket = (
  api: Awaited<ReturnType<typeof openApi>>,
  name: string,
) => addListing(api, { max_attendees: 10, name });

/** A shop with one category and two tickets. */
export const shopWithTwoTickets = async (
  firstName: string,
  secondName: string,
) => {
  const { api, app, category } = await shopWithCategory("Shows");
  const first = await addTicket(api, firstName);
  const second = await addTicket(api, secondName);
  return { api, app, category, first, second };
};

/** A shop with one category and one ticket. */
export const shopWithListing = async (name: string) => {
  const { api, app, category } = await shopWithCategory("Shows");
  return { api, app, category, listing: await addTicket(api, name) };
};

/** A shop with the public Listings link set to one mode. */
export const shopInMode = async (mode: string) => {
  const { app } = await openShop();
  const saved = await setListingsMode(app, mode);
  expect(saved.status).toBe(302);
  return app;
};
