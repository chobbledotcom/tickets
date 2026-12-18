import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** Assert the browser followed a redirect to `destination` and rendered a flash
 *  banner of the expected severity carrying `message`. */
export const expectFlashBanner = (
  browser: TestBrowser,
  destination: string,
  kind: "error" | "success",
  message: string,
): void => {
  assertStringIncludes(browser.redirectedTo, destination);
  expect(browser.answered).toBe(200);
  const banner = requireValue(
    pageRoot(browser.page).querySelector(`.${kind}[role="alert"]`),
    `Expected a ${kind} flash banner on ${browser.currentUrl}`,
  );
  assertStringIncludes(String(banner.textContent), message);
};
