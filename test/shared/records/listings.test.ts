import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import type { SqlStatement } from "#db/sql.ts";
import { buildCreateListingResource } from "#routes/admin/listings-form.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { listingFormView } from "#templates/fields/listing.ts";
import {
  activityMessages,
  getListingActivityLog,
} from "#test-utils/activity-log.ts";
import { storedListingNames } from "#test-utils/db-helpers/listings.ts";
import { baseListingForm } from "#test-utils/factories.ts";
import { testFormParams } from "#test-utils/form-values.ts";
import { describeRecord } from "#test-utils/record-labels.ts";
import { wrapDbClient } from "#test-utils/record-queries.ts";

/** Whether one batch statement writes an activity line. */
const writesActivityLog = (statement: SqlStatement) =>
  statement.sql.includes("activity_log");

/** Create one listing through the record, as the create page submits it. */
const createListing = (name: string) => {
  const form = testFormParams({
    ...baseListingForm,
    maxAttendees: "50",
    maxQuantity: "5",
    name,
    unitPrice: "0",
  });
  return buildCreateListingResource(form, listingFormView("owner")).create(
    form,
  );
};

describeRecord(listingRecord, "Listing", "Listing name", () => {
  test("logs a new listing on that listing's own activity log", async () => {
    const created = await createListing("Pottery day");
    if (!created.ok) throw new Error(created.error);

    expect(
      (await getListingActivityLog(created.row.id)).map(
        (entry) => entry.message,
      ),
    ).toEqual(["Listing 'Pottery day' created"]);
  });

  test("keeps the listing when its log line fails after the commit", async () => {
    const restore = wrapDbClient({
      batch: (statements) => {
        if (statements.some(writesActivityLog)) throw new Error("log down");
      },
      execute: () => null,
    });
    try {
      await expect(createListing("Kept listing")).rejects.toThrow("log down");
    } finally {
      restore();
    }
    expect(await storedListingNames()).toEqual(["Kept listing"]);
    expect(await activityMessages()).toEqual([]);
  });
});
