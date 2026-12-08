import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("admin form layouts", { db: true }, (contract) => {
  for (const width of [375, 1200]) {
    it(`groups a dedicated editor and keeps the list action compact at ${width}px`, async () => {
      await contract.withPage(async (page) => {
        await page.setViewportSize({ height: 800, width });
        await page.goto("/admin/holidays/new");
        const group = page
          .locator('form[action="/admin/holidays"] fieldset')
          .first();
        await group.waitFor();
        expect(await group.locator(":scope > legend").innerText()).toBe(
          "Add holiday",
        );
        expect(
          await group.evaluate((node) => getComputedStyle(node).borderTopWidth),
        ).toBe("1px");
        await page.goto("/admin/attributes");
        const add = page.locator("#new-attribute");
        await add.waitFor();
        expect(await add.getByRole("combobox").getAttribute("name")).toBe(
          "scope",
        );
        expect(await add.locator("fieldset").count()).toBe(0);
        expect(
          await add.evaluate((node) => {
            const style = getComputedStyle(node);
            return [
              style.borderTopWidth,
              style.paddingTop,
              style.flexDirection,
              node.getBoundingClientRect().right <= innerWidth,
            ];
          }),
        ).toEqual(["0px", "0px", "row", true]);
        const name = `Layout ${width}`;
        // single-assignment-ignore: Playwright fills a text box, not an array.
        await add.getByRole("textbox").fill(name);
        await add.getByRole("button", { name: "Add attribute" }).click();
        await page.goto("/admin/attributes");
        expect(
          await page.getByRole("link", { exact: true, name }).count(),
        ).toBe(1);
      });
    });
  }
});
