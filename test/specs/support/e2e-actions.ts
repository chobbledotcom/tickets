/**
 * Shared Cucumber TestBrowser actions: cache invalidation, fresh-install setup,
 * and common admin navigation flows used across feature steps.
 */

import { groups } from "#db/groups.ts";
import { holidays } from "#db/holidays.ts";
import { invalidateListingsCache } from "#db/listings/records.ts";
import { settings } from "#db/settings.ts";
import { invalidateUsersCache } from "#db/users.ts";
import { invalidateCachesForWrite } from "#shared/cache-registry.ts";
import { attendeeLineIndex } from "#test-utils/assertions.ts";
import { extractFormEntries } from "#test-utils/test-browser/forms.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** Invalidate every in-process cache after a fresh-install / destructive DB write. */
export const invalidateAllCaches = (): void => {
  settings.invalidateCache();
  settings.setup.clearCache();
  invalidateUsersCache();
  invalidateListingsCache();
  groups.invalidate();
  holidays.invalidate();
  invalidateCachesForWrite("sessions", { updatedColumns: null });
};

/** Run the setup wizard and log in, landing on the admin dashboard. */
export const setupAndLogin = async (browser: TestBrowser): Promise<void> => {
  await browser.visit("/setup/");
  await browser.submitForm(
    {
      acceptAgreement: "yes",
      adminPassword: "password",
      adminPasswordConfirm: "password",
      adminUsername: "admin",
      country: "GB",
    },
    "Complete setup",
  );
  invalidateAllCaches();
  await browser.clickLink("Log in");
  await browser.submitForm(
    { password: "password", username: "admin" },
    "Login",
  );
};

/** Open a listing's detail page from the dashboard via its name link and return
 * its numeric id (read from the resulting `/admin/listing/<id>` URL). Starts from
 * `/admin/` so it works regardless of the current page. */
export const gotoListing = async (
  browser: TestBrowser,
  name: string,
): Promise<string> => {
  await browser.visit("/admin/");
  await browser.clickLink(name);
  const id = browser.currentUrl.split("/").at(-1)!;
  await browser.visit(`/admin/listing/${id}/attendees`);
  return id;
};

type NamedFields = Record<string, string> & { name: string };

/** Create a listing and return its numeric id, landing on its detail page. */
export const createListing = async (
  browser: TestBrowser,
  fields: NamedFields,
): Promise<string> => {
  await browser.visit("/admin/listing/new?template=custom");
  await browser.submitForm(
    { maxAttendees: "50", maxQuantity: "5", unitPrice: "0", ...fields },
    "Create Listing",
  );
  return gotoListing(browser, fields.name);
};

/** Add an attendee via the quick-add form on the listing's Attendees tab. */
export const addAttendee = async (
  browser: TestBrowser,
  fields: NamedFields,
): Promise<void> => {
  const id = browser.currentUrl.match(/\/admin\/listing\/(\d+)/)?.[1];
  if (id) await browser.visit(`/admin/listing/${id}/attendees`);
  await browser.submitForm({ quantity: "1", ...fields }, "Add Customer");
};

/** Follow the first attendee-edit link on the current page to its editor. */
export const openAttendeeEditor = async (
  browser: TestBrowser,
): Promise<void> => {
  const link = browser.links.find((l) =>
    /\/admin\/attendees\/\d+/.test(l.href),
  );
  if (!link) throw new Error("no attendee edit link on the current page");
  await browser.visit(link.href);
  const editTab = browser.links.find((l) =>
    /\/admin\/attendees\/\d+\/edit$/.test(l.href),
  )!;
  await browser.visit(editTab.href);
};

/** The attendee editor's line index for a listing on the current page. */
export const lineIndexOnPage = (
  browser: TestBrowser,
  listingId: string | number,
): string => {
  const index = attendeeLineIndex(browser.currentHtml, Number(listingId));
  if (index === null) {
    throw new Error(`no editor line for listing ${listingId} on this page`);
  }
  return index;
};

/** One field's value as the current page would submit it, or throw when the
 * page has no such control. */
export const fieldValueOnPage = (
  browser: TestBrowser,
  field: string,
): string => {
  const entry = extractFormEntries(browser.page).find(
    ([name]) => name === field,
  );
  if (!entry) throw new Error(`no ${field} control on this page`);
  return entry[1];
};

/** The places the attendee editor holds for one listing's line. */
export const linePlacesOnPage = (
  browser: TestBrowser,
  listingId: string | number,
): string =>
  fieldValueOnPage(browser, `qty${lineIndexOnPage(browser, listingId)}`);
