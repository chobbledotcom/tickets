import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { LIST, warehouseOwner } from "#test/blackbox/stock-locations.ts";
import {
  describeWithBrowser,
  withSignedInPage,
} from "#test-utils/browser-contract.ts";

describeWithBrowser("the add location form", { db: true }, (contract) => {
  it("shows the Code box, and a filled form adds the location", async () => {
    await warehouseOwner();
    await withSignedInPage(contract.browser, contract.baseUrl, async (page) => {
      await page.goto(`${LIST}/new`);
      const code = page.getByLabel("Code");
      expect(await code.isVisible()).toBe(true);
      // single-assignment-ignore: types in a page box
      await code.fill("wh1");
      // single-assignment-ignore: types in a page box
      await page.getByLabel("Name").fill("Main warehouse");
      await page
        .getByRole("button", { exact: true, name: "Create location" })
        .click();
      await page.waitForURL((url) => url.pathname === `${LIST}/1`);
      expect(await page.getByRole("definition").allTextContents()).toContain(
        "WH1",
      );
      await page.getByRole("link", { exact: true, name: "Edit" }).click();
      expect(await page.getByLabel("Code").inputValue()).toBe("WH1");
    });
  });

  it("the price modifier form still shows its code box only for a promo code", async () => {
    const app = await warehouseOwner();
    await app.submit("/admin/features/modifiers", { enabled: "true" });
    await withSignedInPage(contract.browser, contract.baseUrl, async (page) => {
      await page.goto("/admin/modifiers/new");
      const code = page.locator('input[name="code"]');
      const before = await code.isVisible();
      await page.locator('select[name="trigger"]').selectOption("code");
      expect([before, await code.isVisible()]).toEqual([false, true]);
    });
  });
});
