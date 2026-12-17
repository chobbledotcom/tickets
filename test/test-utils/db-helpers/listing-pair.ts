import type { TestListingOverrides } from "#test-utils/factories.ts";
import type { ListingWithCount } from "#types";
import { fillSoleCapacityListing } from "./attendee-payments.ts";
import { createTestListing } from "./listings.ts";

/** Two listings created back-to-back — the fixture behind every multi-slug
 *  ticket test and every test that asserts a write reaches only the listing it
 *  names. Each side takes its own overrides, so one side can be full, inactive
 *  or priced differently from the other; a one-argument call gives both the
 *  same settings. */
export const createListingPair = async (
  first: TestListingOverrides = {},
  second: TestListingOverrides = first,
): Promise<[ListingWithCount, ListingWithCount]> => {
  const one = await createTestListing(first);
  return [one, await createTestListing(second)];
};

/** The named two-listing fixture: `names[0]` and `names[1]` carry the pair's
 *  settings, so a caller states the names once and the settings once. */
export const createNamedListingPair = (
  names: readonly [string, string],
  first: TestListingOverrides = {},
  second: TestListingOverrides = first,
): Promise<[ListingWithCount, ListingWithCount]> =>
  createListingPair(
    { ...first, name: names[0] },
    { ...second, name: names[1] },
  );

/** Create a two-listing order whose second listing holds one booked slot, so
 *  any further booking of the second line overflows. `names` and `unitPrice`
 *  give the spare-capacity listing first and the single-slot listing second. */
export const createSoldOutListingPair = async (
  names: readonly [available: string, full: string],
  unitPrice: readonly [available: number, full: number],
): Promise<{ listing1: ListingWithCount; listing2: ListingWithCount }> => ({
  listing1: await createTestListing({
    maxAttendees: 50,
    name: names[0],
    unitPrice: unitPrice[0],
  }),
  listing2: await fillSoleCapacityListing({
    name: names[1],
    unitPrice: unitPrice[1],
  }),
});
