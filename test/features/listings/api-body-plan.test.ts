import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getListingWithCount } from "#db/listings/records.ts";
import { bodyToUpdateInput } from "#features/listings/api-body.ts";
import { recurringPlanError } from "#features/subscriptions/listing-rules.ts";
import { t } from "#i18n";
import { requireSuccess } from "#shared/result.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withMonthlyPlan } from "#test-utils/db-helpers/subscriptions.ts";
import { withEnv } from "#test-utils/env.ts";
import { setupStripe } from "#test-utils/settings.ts";

/** The update input that `body` merges over the stored listing. */
const mergedUpdate = async (
  listingId: number,
  body: Record<string, unknown>,
) => {
  const stored = (await getListingWithCount(listingId))!;
  return requireSuccess(
    await withOwnerRole(() => bodyToUpdateInput(body, stored)),
  );
};

describeWithEnv(
  "built-site plan fields in a merged update input",
  { db: true },
  () => {
    it("an absent assign_built_site in the body keeps the stored flag", async () => {
      using _env = withEnv({ CAN_BUILD_SITES: "true" });
      const plan = await createTestListing({
        assignBuiltSite: true,
        initialSiteMonths: 4,
      });

      const storedPlan = await getListingWithCount(plan.id);
      if (!storedPlan) throw new Error(`created plan ${plan.id} is missing`);
      const input = requireSuccess(
        await withOwnerRole(() =>
          bodyToUpdateInput({ max_attendees: 12 }, storedPlan),
        ),
      );
      expect(input).toMatchObject({
        assignBuiltSite: true,
        initialSiteMonths: 4,
        monthsPerUnit: 0,
        purchaseOnly: false,
      });
    });

    it("a listing that assigns no site folds its stored defaults", async () => {
      const listing = await createTestListing({ monthsPerUnit: 0 });

      const input = await mergedUpdate(listing.id, { name: "Plain Update" });
      expect(input.assignBuiltSite).toBe(false);
    });

    it("an update that omits the plan keeps the stored plan for the save rules", async () => {
      await setupStripe();
      const listing = await withMonthlyPlan(await createTestListing());
      const input = await mergedUpdate(listing.id, { unit_price: 0 });
      expect([
        input.recurringPrice,
        input.recurringInterval,
        recurringPlanError(input),
      ]).toEqual([500, "month", t("error.recurring_needs_ticket_price")]);
    });
  },
);
