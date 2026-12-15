/** Shared browser-contract page routing helper for provider hosted checkouts. */

import { config } from "#e2e/config.ts";
import {
  browserLaunchOptions,
  withStrictBrowserTimeouts,
} from "#scripts/browser-options.ts";
import {
  type Browser,
  chromium,
  type Page,
  type Route,
} from "#scripts/playwright.ts";

/** Launch headless Chromium for one contract run and always close it after. */
export const withContractBrowser = async <T>(
  run: (browser: Browser) => Promise<T>,
): Promise<T> => {
  const browser = await chromium.launch(
    browserLaunchOptions(true, config.chromiumExecutable),
  );
  try {
    return await run(browser);
  } finally {
    await browser.close();
  }
};

/** Open a routed page at `startUrl`, run `fn`, and always close the page. */
export const withRoutedCheckoutPage = async <T>(
  browser: Browser,
  startUrl: string,
  handleRoute: (route: Route) => Promise<void>,
  run: (page: Page) => Promise<T>,
): Promise<T> => {
  const page = await browser.newPage();
  withStrictBrowserTimeouts(page);
  try {
    await page.route("**/*", handleRoute);
    await page.goto(startUrl);
    return await run(page);
  } finally {
    await page.close();
  }
};
