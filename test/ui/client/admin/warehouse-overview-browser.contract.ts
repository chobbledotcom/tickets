import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { PREVIEW_STOCK_ITEMS } from "#scripts/preview/warehouse-fixtures.ts";
import {
  addPool,
  POOLS_LIST,
} from "#test/blackbox/stock/allocations/helpers.ts";
import {
  addBulkItem,
  addItem,
  itemBody,
  LIST,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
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

  it("reviews the free quantity and releases only the named hold on a phone", async () => {
    const room = await stockRoom();
    const item = await addBulkItem(room, { quantity: 5, sku: "STAGE-LEADS" });
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 844, width: 390 });
      const path = `${LIST}/${item.id}`;
      await page.goto(path);
      const checkFree = (held: number) =>
        page
          .getByText(t("stock.hold.totals", { free: 5 - held, held }))
          .waitFor();
      const action = (name: string) =>
        page.getByRole("button", { exact: true, name }).click();
      await checkFree(0);
      // single-assignment-ignore: Playwright types the recipient name.
      await page.getByLabel(t("stock.hold.held_for")).fill("Alice");
      // single-assignment-ignore: Playwright types the hold quantity.
      await page.locator("#hold-quantity").fill("2");
      await action(t("stock.hold.review"));
      await page.getByText(t("stock.hold.remaining", { count: 3 })).waitFor();
      expect(
        await page
          .getByText(t("stock.hold.confirm", { name: "Alice", quantity: 2 }))
          .isVisible(),
      ).toBe(true);
      await action(t("stock.hold.create"));
      await checkFree(2);
      await page.reload();
      await checkFree(2);
      await page
        .locator("details")
        .filter({ hasText: "Alice" })
        .locator("summary")
        .click();
      await action(t("stock.hold.release"));
      await checkFree(0);
      await page.reload();
      expect(await page.getByText("Alice").count()).toBe(0);
      await checkFree(0);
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
