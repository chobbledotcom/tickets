import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { LISTING_TEMPLATES } from "#shared/listing-templates.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import {
  featureSetting,
  setupStripe,
  withSetting,
} from "#test-utils/settings.ts";

describeWithBrowser("the listing create form", { db: true }, (contract) => {
  it("shows the Basics section and listing name for every template when a group exists", async () => {
    await setupStripe();
    await createTestGroup({ name: "Test group" });
    await withSetting(
      featureSetting("logistics", "subscriptions"),
      async () => {
        await contract.withPage(async (page) => {
          for (const template of LISTING_TEMPLATES) {
            await page.goto(`/admin/listing/new?template=${template.id}`);
            const basics = page.getByRole("group", { name: "Basics" });
            expect(await basics.isVisible()).toBe(true);
            expect(await basics.locator('input[name="name"]').isVisible()).toBe(
              true,
            );
            expect(
              await page.locator('select[name="listingType"]').isVisible(),
            ).toBe(template.signature.daily === undefined);
          }
        });
      },
    );
  });
});
