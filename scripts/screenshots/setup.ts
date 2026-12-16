/**
 * The browser steps both the screenshot runner and the guide recorder need
 * before they can look at an admin page: make the owner, sign in, and give the
 * site a business address. A guide records from the same starting point, so the
 * two tools cannot drift into photographing different sites.
 */

import { mapSequential } from "#fp";
import type { Locator, Page } from "#scripts/playwright.ts";

export const SCREENSHOT_USERNAME = "screenshots";
export const SCREENSHOT_PASSWORD = "screenshots-password";

export const submitServedForm = async (
  page: Page,
  formSelector: string,
): Promise<void> => {
  const form = page.locator(formSelector);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    form.evaluate((element) =>
      Reflect.apply(Reflect.get(element, "submit"), element, []),
    ),
  ]);
};

export const fillLocator = (
  locator: Locator,
  value: string,
  options?: { force: boolean },
): Promise<void> =>
  // single-assignment-ignore: Playwright locator fills form field
  locator.fill(value, options);

export const fillNamedFields = async (
  page: Page,
  fields: Readonly<Record<string, string>>,
  options?: { force: boolean },
): Promise<void> => {
  await mapSequential(([name, value]: [string, string]) =>
    fillLocator(page.locator(`[name="${name}"]`), value, options),
  )(Object.entries(fields));
};

export const setUpScreenshotAdmin = async (
  page: Page,
  baseUrl: string,
  username = SCREENSHOT_USERNAME,
): Promise<void> => {
  await page.goto(`${baseUrl}/setup/`);
  await fillNamedFields(page, {
    adminPassword: SCREENSHOT_PASSWORD,
    adminPasswordConfirm: SCREENSHOT_PASSWORD,
    adminUsername: username,
  });
  await page.locator('[name="acceptAgreement"]').check();
  await submitServedForm(page, 'form[action="/setup/"]');

  await page.goto(`${baseUrl}/`);
  await fillNamedFields(page, {
    password: SCREENSHOT_PASSWORD,
    username,
  });
  await submitServedForm(page, 'form[action="/admin/login"]');

  await page.goto(`${baseUrl}/admin/settings/emails`);
  await fillNamedFields(page, { businessEmail: "hello@example.com" });
  await submitServedForm(page, 'form[action="/admin/settings/business-email"]');
};
