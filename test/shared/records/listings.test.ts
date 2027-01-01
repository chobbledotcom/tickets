import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { SqlStatement } from "#db/sql.ts";
import { listingFormView } from "#features/listings/fields.ts";
import {
  createListingFromForm,
  parseListingUpdateForm,
} from "#features/listings/form.ts";
import { t } from "#i18n";
import { listingRecord } from "#shared/records/listings.ts";
import {
  activityMessages,
  getListingActivityLog,
} from "#test-utils/activity-log.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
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
  return createListingFromForm(
    form,
    withOwnerRole(() => listingFormView()),
  );
};

describeRecord(listingRecord, "Listing", "Listing name", () => {
  it("logs a new listing on that listing's own activity log", async () => {
    const created = await createListing("Pottery day");
    if (!created.ok) throw new Error(created.error);

    expect(
      (await getListingActivityLog(created.row.id)).map(
        (entry) => entry.message,
      ),
    ).toEqual(["Listing 'Pottery day' created"]);
  });

  it("keeps the listing when its log line fails after the commit", async () => {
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

  it("keeps explicit empty interval or zero price instead of falling back to stored plan", async () => {
    const created = await createListing("Club");
    if (!created.ok) throw new Error(created.error);
    const stored = {
      ...created.row,
      recurringInterval: "month" as const,
      recurringPrice: 500,
      unitPrice: 500,
    };
    const parsed = await parseListingUpdateForm(
      stored,
      withOwnerRole(() => listingFormView()),
      testFormParams({
        ...baseListingForm,
        maxAttendees: "50",
        maxQuantity: "5",
        name: "Club",
        slug: stored.slug,
        unitPrice: "5.00",
      }),
    );
    if (!parsed.ok) throw new Error(parsed.error);

    expect(
      await listingRecord.rule(
        { ...parsed.value, recurringInterval: "", recurringPrice: 500 },
        stored,
      ),
    ).toEqual({
      error: t("error.recurring_interval_required"),
      ok: false,
    });
    expect(
      await listingRecord.rule(
        { ...parsed.value, recurringInterval: "month", recurringPrice: 0 },
        stored,
      ),
    ).toEqual({
      error: t("error.recurring_price_required"),
      ok: false,
    });
    expect(
      (
        await listingRecord.rule(
          { ...parsed.value, recurringInterval: "", recurringPrice: 0 },
          stored,
        )
      ).ok,
    ).toBe(true);
  });
});
