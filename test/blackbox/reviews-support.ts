/** Shared setup for the black-box review tests: the form values, the save
 *  follow-up, and the reviews switch around one scenario. */

import { expect } from "@std/expect";
import type { App, Fields, Page } from "#test/blackbox/driver.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  disablePublicSite,
  enablePublicSite,
  setReviewsPageEnabled,
} from "#test-utils/settings.ts";
import { loggedIn } from "./settings.ts";

export const fields = (name: string, url: string, text = "A new review.") => ({
  date: "2026-11-24",
  name,
  rating: "5",
  text,
  url,
});

export const follow = (app: App, page: Page): Promise<Page> => {
  expect(page.status).toBe(302);
  if (page.location === null) throw new Error("The save named no address.");
  return app.get(page.location);
};

/** Send one form and require its redirect. */
export const saveRedirect = async (
  app: App,
  path: string,
  values: Fields,
  form: string,
): Promise<Page> => {
  const page = await app.submit(path, values, form);
  expect(page.status).toBe(302);
  return page;
};

export const addReview = async (
  app: App,
  name: string,
  url: string,
): Promise<Page> =>
  follow(
    app,
    await app.submit(
      "/admin/site/reviews/new",
      fields(name, url),
      "/admin/site/reviews",
    ),
  );

export const addLinkedReview = async (
  app: App,
  name: string,
  url: string,
  item: string,
): Promise<Page> =>
  follow(
    app,
    await app.submit(
      "/admin/site/reviews/new",
      { ...fields(name, url), reviewItems: item },
      "/admin/site/reviews",
    ),
  );

/** One new product with one new review linked to it. */
export const linkedProduct = async (
  app: App,
  name: string,
  url: string,
  productName: string,
) => {
  const listing = await createTestListing({ name: productName });
  await addLinkedReview(app, name, url, `listing:${listing.id}`);
  return listing;
};

export const deleteReview = async (app: App, name: string): Promise<Page> =>
  follow(
    app,
    await app.submit("/admin/site/reviews/1/delete", {
      confirmIdentifier: name,
    }),
  );

export const enableReviews = async (): Promise<void> => {
  await enablePublicSite();
  await setReviewsPageEnabled(true);
};

export const cleanUp = async (): Promise<void> => {
  await setReviewsPageEnabled(false);
  await disablePublicSite();
};

export const withReviews = async (
  body: (app: App) => Promise<void>,
): Promise<void> => {
  await enableReviews();
  try {
    await body(await loggedIn());
  } finally {
    await cleanUp();
  }
};
