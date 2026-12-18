import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

export type FlashKind = "error" | "info" | "success";

/** Assert `browser` followed a redirect to `destination`, answered 200, and
 *  rendered an alert matching `selector` containing `message`; return the
 *  trimmed banner text. */
const readAlertBanner = (
  browser: TestBrowser,
  destination: string,
  selector: string,
  message: string,
): string => {
  assertStringIncludes(browser.redirectedTo, destination);
  expect(browser.answered).toBe(200);
  const banner = requireValue(
    pageRoot(browser.page).querySelector(selector),
    `Expected flash banner "${selector}" on ${browser.currentUrl}`,
  );
  const text = String(banner.textContent).trim();
  assertStringIncludes(text, message);
  return text;
};

/** Assert the browser followed a redirect to `destination` and rendered a flash
 *  banner of the expected severity carrying `message`. */
export const expectFlashBanner = (
  browser: TestBrowser,
  destination: string,
  kind: FlashKind,
  message: string,
): void => {
  readAlertBanner(browser, destination, `.${kind}[role="alert"]`, message);
};

/** Assert a form-scoped flash redirect landed on `destination` targeting
 *  `formId`, rendered its alert banner inside `#${formId}`, and return the
 *  trimmed banner copy for callers that also pin exact wording. */
export const expectFormFlashBanner = (
  browser: TestBrowser,
  formId: string,
  destination: string,
  kind: FlashKind,
  message: string,
): string => {
  assertStringIncludes(browser.redirectedTo, `form=${formId}#${formId}`);
  return readAlertBanner(
    browser,
    destination,
    `#${formId} .${kind}[role="alert"]`,
    message,
  );
};
