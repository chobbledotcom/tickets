import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { expectRefusalHeaders } from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

const firstResponse = (browser: TestBrowser): Response =>
  requireValue(browser.page.firstResponse, "The browser has no response");

export const expectPostRedirect = (
  browser: TestBrowser,
  destination: string | RegExp,
): void => {
  expectSeeOther(firstResponse(browser), destination);
};

const alertText = (browser: TestBrowser, selector: string): string => {
  const banner = requireValue(
    pageRoot(browser.page).querySelector(`${selector}[role="alert"]`),
    `Expected an alert at "${selector}" on ${browser.currentUrl}`,
  );
  return banner.textContent.trim();
};

/** The POST itself must explain the refusal, even if the form posts elsewhere. */
export const expectInlineError = (
  browser: TestBrowser,
  message: string | RegExp,
  status = 422,
  formId?: string,
): void => {
  expectRefusalHeaders(firstResponse(browser), status);
  expect(browser.redirectedTo).toBe("");
  const text = alertText(browser, formId ? `#${formId} .error` : ".error");
  if (typeof message === "string") expect(text).toBe(message);
  else expect(text).toMatch(message);
};

export const expectDeleteMismatch = (
  world: TicketsWorld,
  label: string,
): void => {
  expectInlineError(
    scenarioBrowser(world),
    `${label} does not match. Please type the exact ${label.toLowerCase()} to confirm deletion.`,
  );
};

const readFlashBanner = (
  browser: TestBrowser,
  destination: string,
  selector: string,
  message: string,
): string => {
  expectPostRedirect(browser, destination);
  assertStringIncludes(browser.redirectedTo, destination);
  expect(browser.answered).toBe(200);
  const text = alertText(browser, selector);
  assertStringIncludes(text, message);
  return text;
};

/** Assert the browser followed a redirect to `destination` and rendered a flash
 *  banner of the expected severity carrying `message`. */
export const expectFlashBanner = (
  browser: TestBrowser,
  destination: string,
  kind: "error" | "info" | "success",
  message: string,
): void => {
  readFlashBanner(browser, destination, `.${kind}`, message);
};

/** Assert a form-scoped flash redirect landed on `destination` targeting
 *  `formId`, rendered its alert banner inside `#${formId}`, and return the
 *  trimmed banner copy for callers that also pin exact wording. */
export const expectFormFlashBanner = (
  browser: TestBrowser,
  formId: string,
  destination: string,
  message: string,
): string => {
  assertStringIncludes(browser.redirectedTo, `form=${formId}#${formId}`);
  return readFlashBanner(browser, destination, `#${formId} .success`, message);
};
