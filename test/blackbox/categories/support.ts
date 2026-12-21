/** Shared black-box helpers for the category test suites. */

import { expect } from "@std/expect";
import type { Api } from "#test/blackbox/api.ts";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { boxText, idFromRedirect } from "#test/blackbox/settings.ts";

export const CATEGORIES = "/admin/categories";
export const NEW_CATEGORY = `${CATEGORIES}/new`;
export const LISTINGS_LINK = '<a href="/listings">Listings</a>';

/** Create one category through its form. */
export const makeCategory = async (
  app: App,
  fields: Fields,
): Promise<{ id: number; slug: string }> => {
  const made = await app.submit(NEW_CATEGORY, fields, CATEGORIES);
  const id = idFromRedirect(made, CATEGORIES);
  const edit = await app.get(`${CATEGORIES}/${id}/edit`);
  return { id, slug: boxText(edit.html, "slug") };
};

/** The category edit form on one category page. */
export const categoryEditForm = async (
  app: App,
  categoryId: number,
): Promise<{ action: string; page: Page; pagePath: string }> => {
  const pagePath = `${CATEGORIES}/${categoryId}/edit`;
  return {
    action: pagePath,
    page: await app.get(pagePath),
    pagePath,
  };
};

export const topLevel = (app: App, name: string) =>
  makeCategory(app, { name, parentCategoryId: "" });

export const childOf = (app: App, parentId: number, name: string) =>
  makeCategory(app, { name, parentCategoryId: String(parentId) });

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
  app.submit("/admin/site/listings", { publicListingsMode: mode });

/** A shop with one top level category. */
export const shopWithCategory = async (name: string) => {
  const { api, app } = await openShop();
  return { api, app, category: await topLevel(app, name) };
};

export const addTicket = (api: Api, name: string) =>
  addListing(api, { max_attendees: 10, name });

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
  expect(saved.status).toBe(303);
  return app;
};
