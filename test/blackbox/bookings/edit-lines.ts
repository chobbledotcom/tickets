import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Api } from "#test/blackbox/api.ts";
import { addListing } from "#test/blackbox/seed.ts";
import { boxText } from "#test/blackbox/settings.ts";

export const editLineIndexFor = (html: string, listingId: number): string => {
  const match = html.match(
    new RegExp(
      `name="lineListing(\\d+)"[^>]*value="${listingId}"|value="${listingId}"[^>]*name="lineListing(\\d+)"`,
    ),
  );
  return requireValue(
    match?.[1] ?? match?.[2],
    `Expected lineListing input for listing ${listingId}`,
  );
};

export const qtyOf = (html: string, listingId: number): string =>
  boxText(html, `qty${editLineIndexFor(html, listingId)}`);

export const addDailyRig = (api: Api, name: string) =>
  addListing(api, {
    bookable_days: VALID_DAY_NAMES,
    customisable_days: true,
    day_prices: { 1: 0, 2: 0, 3: 0 },
    duration_days: 3,
    listing_type: "daily",
    max_attendees: 20,
    max_quantity: 10,
    maximum_days_after: 365,
    minimum_days_before: 0,
    name,
  });
