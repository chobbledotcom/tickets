import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import { testCookie } from "#test-utils/session.ts";

describeWithBrowser("the Settings Add menu", { db: true }, (contract) => {
  for (const width of [375, 1200]) {
    it(`opens a dedicated attribute form from the third level at ${width}px`, async () => {
      const app = createApp(inProcess, await testCookie());
      await app.submit("/admin/features/attributes", { enabled: "true" });
      await contract.withPage(async (page) => {
        await page.setViewportSize({ height: 800, width });
        await page.goto("/admin/settings");
        await page
          .locator(".admin-nav-group")
          .getByRole("link", { exact: true, name: "Attributes" })
          .click();
        const form = page.locator('form[action="/admin/attributes"]');
        expect(await form.count()).toBe(0);

        const collection =
          width === 375
            ? page.getByRole("navigation", { exact: true, name: "Attributes" })
            : page.locator(
                '#main-nav li:has(> a[href="/admin/attributes"]) > ul',
              );
        const add = collection.getByRole("link", { exact: true, name: "Add" });
        await add.click();
        await page.waitForURL("**/admin/attributes/new");
        expect(await add.getAttribute("class")).toBe("active");
        const group = form.locator("fieldset");
        expect(await group.locator("legend").innerText()).toBe("Add attribute");
        expect(await group.getByRole("combobox").getAttribute("name")).toBe(
          "scope",
        );
        expect(
          await group.evaluate((node) => getComputedStyle(node).borderTopWidth),
        ).toBe("1px");
        const name = `Layout ${width}`;
        // single-assignment-ignore: Playwright fills a text box, not an array.
        await group.getByRole("textbox").fill(name);
        await form.getByRole("button", { name: "Create attribute" }).click();
        const detailPath = /^\/admin\/attributes\/\d+$/;
        await page.waitForURL((url) => detailPath.test(url.pathname));
        expect(
          await page.getByRole("link", { exact: true, name: "Add" }).count(),
        ).toBe(0);
        await page.goto("/admin/attributes");
        expect(
          await page.getByRole("link", { exact: true, name }).count(),
        ).toBe(1);
      });
    });
  }
});
