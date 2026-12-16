import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

describeWithBrowser("ticket quantities", { db: true }, (contract) => {
  it("creates and renames an unlinked service event and removes its last hold", async () => {
    const listing = await createTestListing({ name: "Studio" });
    await contract.withPage(async (page) => {
      await page.goto("/admin/servicing/new");
      const form = page.locator("#servicing-form");
      const name = form.locator('[name="name"]');
      const quantity = form.locator(`[name="quantity${listing.id}"]`);
      expect(await quantity.inputValue()).toBe("0");
      // single-assignment-ignore: Playwright fills a text box.
      await name.fill("Inspection");
      await form.getByRole("button", { name: "Create service event" }).click();
      const editPath = /^\/admin\/servicing\/\d+$/;
      await page.waitForURL((url) => editPath.test(url.pathname));
      expect(await page.locator("h1").innerText()).toBe("Inspection");

      const save = form.getByRole("button", { name: "Save service event" });
      // single-assignment-ignore: Playwright fills a text box.
      await name.fill("Annual inspection");
      await save.click();
      expect(await page.locator("h1").innerText()).toBe("Annual inspection");

      for (const count of ["1", "0"]) {
        // single-assignment-ignore: Playwright fills a number box.
        await quantity.fill(count);
        await save.click();
        await page.reload();
        expect(await quantity.inputValue()).toBe(count);
      }

      await page.goto("/admin/servicing");
      const row = page.getByRole("row", { name: /Annual inspection/ });
      expect(await row.innerText()).toContain("No places held");
      await page.goto("/admin/");
      const job = page.locator("li").filter({ hasText: "Annual inspection" });
      expect(await job.innerText()).toContain("No places held");
    });
  });

  it("refuses an empty public order and lets the buyer correct it", async () => {
    const first = await createTestListing({ fields: "email", name: "Studio" });
    const second = await createTestListing({ fields: "email", name: "Hall" });
    await contract.withPage(async (page) => {
      const path = `/ticket/${first.slug}+${second.slug}`;
      await page.goto(path);
      const form = page.locator(`form[action="${path}"]`);
      // single-assignment-ignore: Playwright fills a text box.
      await form.locator('[name="name"]').fill("Sam");
      // single-assignment-ignore: Playwright fills a text box.
      await form.locator('[name="email"]').fill("sam@example.com");
      const submit = form.getByRole("button", { name: "Continue" });
      await submit.click();
      expect(page.url()).toBe(new URL(path, contract.baseUrl).href);
      const error = form.getByRole("alert");
      expect(await error.innerText()).toBe("Please select at least one ticket");
      await form.locator(`[name="quantity${first.id}"]`).selectOption("1");
      expect(await error.count()).toBe(0);
      expect(await submit.isEnabled()).toBe(true);
    });
  });
});
