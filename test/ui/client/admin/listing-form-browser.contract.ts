import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { LISTING_TEMPLATES } from "#shared/listings/templates.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { withEnv } from "#test-utils/env.ts";
import { adminFormPost } from "#test-utils/session.ts";
import {
  featureSetting,
  setupStripe,
  withSetting,
} from "#test-utils/settings.ts";

describeWithBrowser("the listing create form", { db: true }, (contract) => {
  it("lets a renewal tier be hidden without turning off defaults", async () => {
    using _builder = withEnv({ CAN_BUILD_SITES: "true" });
    await setupStripe();
    const { response } = await adminFormPost("/admin/listing-defaults", {
      defaultHidden: "0",
    });
    expect(response.status).toBe(302);
    await contract.withPage(async (page) => {
      await page.goto("/admin/listing/new?template=custom");
      const hidden = page.locator('input[name="hidden"]');
      const defaults = page.locator("#use-defaults");
      const fill = (name: string, value: string) =>
        // single-assignment-ignore: Playwright fills an input
        page.locator(`input[name="${name}"]`).fill(value);
      await hidden.waitFor({ state: "hidden" });
      expect(await defaults.isChecked()).toBe(true);
      await page.locator(".listing-advanced > summary").click();
      await fill("monthsPerUnit", "12");
      await hidden.waitFor({ state: "visible" });
      await fill("monthsPerUnit", "0");
      await hidden.waitFor({ state: "hidden" });
      await fill("monthsPerUnit", "12");
      await fill("name", "Annual renewal");
      await fill("maxAttendees", "20");
      await fill("unitPrice", "10");
      await page.locator('input[name="purchaseOnly"]').check();
      const create = page.getByRole("button", { name: "Create Listing" });
      await create.click();
      await page
        .getByText(
          "Months per unit requires No check-in and Hidden listing to be enabled.",
        )
        .waitFor();
      await hidden.check();
      expect(await defaults.isChecked()).toBe(true);
      await create.click();
      await page.getByText("Listing created").waitFor();
    });
  });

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
