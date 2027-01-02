/** Owner saves of the listing form, run through the create and edit
 *  resources the way the production handlers run them. */

import { getStoredListingWithCount } from "#db/listings/records.ts";
import { listingFormView } from "#features/listings/fields.ts";
import {
  createListingFromForm,
  updateListingFromForm,
} from "#features/listings/form.ts";
import type { WriteVerdict } from "#shared/rest/record.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import {
  type TestFormValues,
  testFormParams,
} from "#test-utils/form-values.ts";
import type { Listing, ListingWithCount } from "#types";

/** The smallest form the create page accepts, plus the given boxes. Every
 *  box the page draws carries a value, and the count and price boxes carry
 *  the declared column defaults. */
export const listingForm = (extra: TestFormValues = {}) =>
  testFormParams({
    durationDays: "1",
    maxAttendees: "50",
    maximumDaysAfter: "90",
    maxPrice: "100.00",
    maxQuantity: "5",
    minimumDaysBefore: "1",
    minQuantity: "1",
    name: "Parsed listing",
    unitPrice: "0",
    ...extra,
  });

/** Run one create save as the production create handler does. */
export const tryCreateListing = (extra: TestFormValues = {}) =>
  createListingFromForm(
    listingForm(extra),
    withOwnerRole(() => listingFormView()),
  );

export const createListing = async (
  extra: TestFormValues = {},
): Promise<Listing> => {
  const result = await tryCreateListing(extra);
  if (!result.ok) throw new Error(`create failed: ${result.error}`);
  return result.row;
};

/** Run one edit save against the stored row, as the production edit handler
 *  does. A daily listing's effective date is already empty, so the save's date
 *  guard must see the value the row still stores. */
export const saveListingEdit = async (
  id: number,
  extra: TestFormValues = {},
): Promise<WriteVerdict<ListingWithCount>> => {
  const form = listingForm({ slug: "kept-slug", ...extra });
  const stored = (await getStoredListingWithCount(id))!;
  return updateListingFromForm(
    stored,
    withOwnerRole(() => listingFormView()),
    form,
  );
};

export const updateListing = async (
  id: number,
  extra: TestFormValues = {},
): Promise<Listing> => {
  const result = await saveListingEdit(id, extra);
  if (result.kind !== "written") {
    throw new Error(`update failed: ${JSON.stringify(result)}`);
  }
  return result.row;
};
