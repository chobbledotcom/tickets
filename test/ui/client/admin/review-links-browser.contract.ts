import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import {
  addLinkedReview,
  withReviews,
} from "#test/blackbox/reviews-support.ts";
import {
  describeWithBrowser,
  withSignedInPage,
} from "#test-utils/browser-contract.ts";
import {
  createDeactivatedTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";

const longName =
  "Zebra photography in the national park with a guide and a picnic at sunset";

describeWithBrowser("the review link editor", { db: true }, (contract) => {
  test("shows full labels on phones and saves every checked item", () =>
    withReviews(async (app) => {
      const listing = await createTestListing({ name: "Active listing" });
      for (const number of [1, 2, 3, 4, 5]) {
        await createTestListing({ name: `Listing ${number}` });
      }
      const inactive = await createDeactivatedTestListing({ name: longName });
      await addLinkedReview(app, "Reviewer", "", `listing:${listing.id}`);

      await withSignedInPage(
        contract.browser,
        contract.baseUrl,
        async (page) => {
          const edit = "/admin/site/reviews/1/edit";
          await page.setViewportSize({ height: 800, width: 1200 });
          await page.goto(edit);
          const more = page.getByText("More listings", { exact: true });
          await more.click();
          const title = page.getByTitle(longName, { exact: true });
          const clipped = () =>
            title.evaluate((label) => label.scrollWidth > label.clientWidth);
          const firstGrid = page.locator(".linked-items-options").first();
          const columns = () =>
            firstGrid.evaluate(
              (grid) =>
                getComputedStyle(grid).gridTemplateColumns.split(" ").length,
            );
          expect(await columns()).toBe(3);
          expect(await clipped()).toBe(true);

          await page.setViewportSize({ height: 800, width: 390 });
          expect(await columns()).toBe(1);
          expect(await clipped()).toBe(false);
          await page
            .getByRole("checkbox", { exact: true, name: longName })
            .check();
          await more.click();

          const saveAndReopen = async () => {
            await page
              .getByRole("button", { exact: true, name: "Save" })
              .click();
            await page.waitForURL(
              (url) => url.pathname === "/admin/site/reviews",
            );
            await page.goto(edit);
          };
          await saveAndReopen();
          await saveAndReopen();
          expect(
            await page
              .locator('input[name="reviewItems"]:checked')
              .evaluateAll((inputs) =>
                inputs.map((input) => input.getAttribute("value")),
              ),
          ).toEqual([`listing:${listing.id}`, `listing:${inactive.id}`]);
        },
      );
    }));
});
