import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { boxText } from "#test/blackbox/settings.ts";
import { attendeeLineIndex } from "#test-utils/assertions.ts";

export const SAT = "2026-12-19";
export const SUN = "2026-12-20";

export const editLineIndexFor = (html: string, listingId: number): string =>
  requireValue(
    attendeeLineIndex(html, listingId),
    `Expected lineListing input for listing ${listingId}`,
  );

export const qtyOf = (html: string, listingId: number): string =>
  boxText(html, `qty${editLineIndexFor(html, listingId)}`);

export const submitEdits = (
  app: App,
  page: Page,
  orderPath: string,
  edits: readonly (readonly [number, string])[],
  extra: Record<string, string> = {},
) =>
  app.submitPage(page, orderPath, {
    ...Object.fromEntries(
      edits.map(([listingId, qty]) => [
        `qty${editLineIndexFor(page.html, listingId)}`,
        qty,
      ]),
    ),
    ...extra,
  });

export const addDailyRig = (
  api: Api,
  name: string,
  extra: Record<string, unknown> = {},
) =>
  addListing(api, {
    customisable_days: true,
    day_prices: { 1: 0, 2: 0, 3: 0 },
    duration_days: 3,
    listing_type: "daily",
    max_attendees: 20,
    max_quantity: 10,
    maximum_days_after: 365,
    minimum_days_before: 0,
    name,
    ...extra,
  });
