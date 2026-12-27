/** Factories for the attendee form's lines. */

import type { AttendeeFormLine } from "#features/admin/attendee-form-model.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

/** One attendee-form line booking listing 1, overridable per test. */
export const attendeeFormLine = (
  overrides: Partial<AttendeeFormLine> = {},
): AttendeeFormLine => ({
  existingBooking: null,
  fault: null,
  key: "",
  listing: testListingWithCount({ id: 1, maxQuantity: 5 }),
  listingId: 1,
  noQuantity: false,
  packageGroupId: 0,
  packagePrice: null,
  parentListingId: 0,
  priceRaw: "",
  quantity: null,
  ...overrides,
});
