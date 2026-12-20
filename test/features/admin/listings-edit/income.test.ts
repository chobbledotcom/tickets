/**
 * Correcting a listing's projected income by hand.
 *
 * The owner types the figure the listing should show, and the difference from
 * what it currently projects is posted as a write-off. The route is owner-only
 * and reads the figure from the `income` field.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { t } from "#i18n";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { adminFormPost } from "#test-utils/session.ts";

const incomeOf = async (id: number): Promise<number> =>
  (await getListingWithCount(id))!.income;

describeWithEnv("correcting a listing's income", { db: true }, () => {
  it("moves the projection to the figure the owner typed", async () => {
    const listing = await createTestListing({ name: "Wrong Income" });
    expect(await incomeOf(listing.id)).toBe(0);

    const { response } = await adminFormPost(
      `/admin/listing/${listing.id}/income`,
      { income: "25.00" },
    );

    expectFlash(response, t("listings_table.adjust_income_success"));
    expect(await incomeOf(listing.id)).toBe(2500);
  });

  it("posting the same figure again changes nothing", async () => {
    const listing = await createTestListing({ name: "Twice" });
    await adminFormPost(`/admin/listing/${listing.id}/income`, {
      income: "40.00",
    });

    await adminFormPost(`/admin/listing/${listing.id}/income`, {
      income: "40.00",
    });

    expect(await incomeOf(listing.id)).toBe(4000);
  });

  it("refuses a figure that is not an amount", async () => {
    const listing = await createTestListing({ name: "Not A Number" });

    const { response } = await adminFormPost(
      `/admin/listing/${listing.id}/income`,
      { income: "quite a lot", name: "Not a listing edit" },
    );

    const html = await expectFormError(response, "Enter a valid amount");
    expect(html).toContain('value="quite a lot"');
    expect(html).not.toContain("Not a listing edit");
    expect(await incomeOf(listing.id)).toBe(0);
  });
});
