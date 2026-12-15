import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { PREVIEW_STOCK_ITEMS } from "#scripts/preview/fixtures.ts";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("the warehouse record sheet", { db: true }, (contract) => {
  it("finds stock by SKU and keeps its location before the work on a phone", async () => {
    const room = await stockRoom();
    const { body } = PREVIEW_STOCK_ITEMS[0];
    await addItem(room.api, itemBody(room, body));

    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 844, width: 390 });
      await page.goto("/admin/stock/items");
      const search = page.getByRole("searchbox");
      // single-assignment-ignore: Playwright fills a text box, not an array.
      await search.fill(body.sku);
      await search.press("Enter");
      await page.getByRole("link", { exact: true, name: body.name }).click();
      const rail = page.locator(".record-sheet-sidebar");
      const document = page.locator(".record-sheet-document");
      expect(await rail.innerText()).toContain(body.sku);
      expect(await rail.innerText()).toContain(room.bin.path);
      expect(
        await document.getByText("History", { exact: true }).isVisible(),
      ).toBe(true);

      for (const width of [390, 1280]) {
        await page.setViewportSize({ height: 844, width });
        const identity = await rail.boundingBox();
        const work = await document.boundingBox();
        if (!identity || !work)
          throw new Error("Stock overview has no visible record sheet");
        if (width === 390) {
          expect(identity.y + identity.height).toBeLessThanOrEqual(work.y + 1);
        } else {
          expect(identity.x + identity.width).toBeLessThanOrEqual(work.x + 1);
        }
      }
    });
  });
});
