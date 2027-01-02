/** Fractional counts: the listing form and the listing JSON API refuse the
 *  same submitted value. The shared declaration is the catalog field's kind —
 *  the form's installed validator and the API's kind check read the same
 *  kinds, so one surface cannot accept what the other refuses. */

import { expect } from "@std/expect";
import { beforeAll, it } from "@std/testing/bdd";
import { bodyToCreateInput } from "#features/listings/api-body.ts";
import { listingFormView } from "#features/listings/fields.ts";
import { createListingFromForm } from "#features/listings/form.ts";
import { ensureMessageGroups } from "#i18n";
import type { CreateListingBody } from "#shared/records/listing-body.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  type TestFormValues,
  testFormParams,
} from "#test-utils/form-values.ts";

const listingForm = (extra: TestFormValues = {}) =>
  testFormParams({
    durationDays: "1",
    maxAttendees: "50",
    maximumDaysAfter: "90",
    maxPrice: "100.00",
    maxQuantity: "5",
    minimumDaysBefore: "1",
    minQuantity: "1",
    name: "Parsed listing",
    ...extra,
  });

/** One fractional value submitted to both surfaces, with each surface's own
 *  refusal message. */
const FRACTIONAL_CASES: readonly {
  apiBody: CreateListingBody;
  apiError: string;
  formError: string;
  formExtra: TestFormValues;
}[] = [
  {
    apiBody: { max_attendees: 10, max_quantity: 1.5, name: "Test" },
    apiError: "max_quantity has an invalid value",
    formError: "Max items per purchase must be a whole number",
    formExtra: { maxQuantity: "1.5" },
  },
  {
    apiBody: { max_attendees: 10, minimum_days_before: 1.5, name: "Test" },
    apiError: "minimum_days_before has an invalid value",
    formError:
      "Minimum days notice (for daily listings) must be a whole number",
    formExtra: { minimumDaysBefore: "1.5" },
  },
];

describeWithEnv("listing whole-number parity", { db: true }, () => {
  beforeAll(() => ensureMessageGroups(["listings-table", "validation"]));

  it("the form and the JSON API refuse the same fractional value", async () => {
    for (const {
      apiBody,
      apiError,
      formError,
      formExtra,
    } of FRACTIONAL_CASES) {
      const form = listingForm(formExtra);
      const formResult = await createListingFromForm(
        form,
        withOwnerRole(() => listingFormView()),
      );
      expect(formResult.ok).toBe(false);
      if (!formResult.ok) expect(formResult.error).toBe(formError);

      const apiResult = await withOwnerRole(() => bodyToCreateInput(apiBody));
      expect(apiResult.ok).toBe(false);
      if (!apiResult.ok) expect(apiResult.error).toBe(apiError);
    }
  });
});
