import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { PREVIEW_STOCK_ITEMS } from "#scripts/preview/warehouse-fixtures.ts";
import {
  addPool,
  POOLS_LIST,
} from "#test/blackbox/stock/allocations/helpers.ts";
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

  it("keeps long pool names and location actions within the phone screen", async () => {
    const room = await stockRoom();
    const pool = await addPool(room.api, "MainStageEquipment".repeat(3));
    const item = await addItem(room.api, itemBody(room, { pool_id: pool.id }));
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 844, width: 390 });
      await page.goto(`${POOLS_LIST}/${pool.id}`);
      const summary = page.locator(".record-sheet-sidebar");
      expect(await summary.innerText()).toContain(pool.name);
      expect(await summary.innerText()).toMatch(/Usable stock\s+1/i);
      const fits = () =>
        page
          .locator("html")
          .evaluate((root) => root.scrollWidth <= root.clientWidth);
      expect(await fits()).toBe(true);
      await page.getByRole("link", { exact: true, name: item.name }).click();
      expect(await fits()).toBe(true);
      await summary.getByRole("link", { name: room.bin.path }).click();
      expect(await fits()).toBe(true);
      await summary.getByRole("link", { name: "View stock here" }).click();
      const result = page.getByRole("link", { exact: true, name: item.name });
      expect(await result.isVisible()).toBe(true);
    });
  });
});
