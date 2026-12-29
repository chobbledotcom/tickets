import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { PREVIEW_STOCK_ITEMS } from "#scripts/preview/stock-fixtures.ts";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import {
  addBulkItem,
  addItem,
  bookTwoDates,
  itemBody,
  LIST,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { reserve, unitBooking } from "#test/blackbox/stock/reservations.ts";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

describeWithBrowser("the warehouse record sheet", { db: true }, (contract) => {
  it("places a hold, finds it from another search and releases it", async () => {
    const room = await stockRoom();
    const { body } = PREVIEW_STOCK_ITEMS.find(
      (item) => item.body.sku === "MIC-01",
    )!;
    const mic = await addItem(room.api, itemBody(room, body));
    await contract.withPage(async (page) => {
      await page.goto(`${LIST}/${mic.id}`);
      // single-assignment-ignore: Playwright fills a text box, not an array.
      await page.getByLabel("Held for").fill("Ada");
      // single-assignment-ignore: Playwright fills a date box, not an array.
      await page.getByLabel("Last day").fill("2099-01-01");
      await page.getByRole("button", { name: "Review hold" }).click();
      expect(await page.getByText("Ada", { exact: true }).isVisible()).toBe(
        true,
      );
      await page.getByRole("button", { name: "Place hold" }).click();
      const release = page.getByRole("button", { name: "Release hold" });
      await release.waitFor();
      const checkout = page.getByRole("button", { name: "Check out" });
      expect(await checkout.count()).toBe(0);
      await page.goto(`${LIST}?q=PA-01`);
      const review = page.getByRole("link", { name: "View reserved stock" });
      await review.click();
      expect(
        await page
          .getByRole("cell", { exact: true, name: "Reserved" })
          .isVisible(),
      ).toBe(true);
      await page.getByRole("link", { name: body.name }).click();
      expect(await page.getByText("Ada", { exact: true }).isVisible()).toBe(
        true,
      );
      await release.click();
      await checkout.waitFor();
      expect(await release.count()).toBe(0);
      await page.goto(LIST);
      await review.click();
      expect(await page.getByText("No stock is reserved.").isVisible()).toBe(
        true,
      );
    });
  });

  it("cancels a review and releases only the selected part of a batch", async () => {
    const room = await stockRoom();
    const cables = await addBulkItem(room, { quantity: 5 });
    await contract.withPage(async (page) => {
      await page.goto(`${LIST}/${cables.id}`);
      const review = async (name: string, count: string) => {
        // single-assignment-ignore: Playwright fills form controls.
        await page.getByLabel("Held for").fill(name);
        // single-assignment-ignore: Playwright fills form controls.
        await page.getByRole("spinbutton", { name: "Quantity" }).fill(count);
        await page.getByRole("button", { name: "Review hold" }).click();
      };
      const place = page.getByRole("button", { name: "Place hold" });
      await review("Pat", "5");
      await page.getByRole("link", { exact: true, name: "Cancel" }).click();
      const release = page.getByRole("button", { name: "Release hold" });
      expect(await release.count()).toBe(0);
      await review("Ada", "2");
      await place.click();
      await review("Ben", "1");
      await place.click();
      expect(await release.count()).toBe(2);
      const recipient = (name: string) =>
        page
          .getByRole("row")
          .filter({ has: page.getByText(name, { exact: true }) });
      await recipient("Ada")
        .getByRole("button", { name: "Release hold" })
        .click();
      expect(await recipient("Ada").count()).toBe(0);
      expect(await recipient("Ben").isVisible()).toBe(true);
      const quantity = page.getByLabel("Quantity", { exact: true });
      expect(await quantity.getAttribute("max")).toBe("4");
    });
  });

  it("checks out a reservation and returns it to a chosen bin on a phone", async () => {
    const { app, id, unit, bin } = await unitBooking();
    await reserve(app, id, unit.sku);
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 740, width: 320 });
      await page.goto(`/admin/attendees/${id}/stock`);
      const list = page.locator(".packing-list");
      const checkout = list.getByRole("button", {
        exact: true,
        name: "Check out",
      });
      const boxes = page.locator(
        "html, .packing-list, .packing-list .table-scroll",
      );
      const overflow = () =>
        boxes.evaluateAll((nodes) =>
          nodes.map((box) => box.scrollWidth - box.clientWidth),
        );
      expect(await checkout.isVisible()).toBe(true);
      expect(await overflow()).toEqual([0, 0, 0]);
      await checkout.click();
      const flash = list.locator("#stock-result");
      await flash.waitFor();
      expect(await flash.innerText()).toContain(`${unit.name} checked out.`);
      const select = list.getByLabel("Return bin");
      await select.selectOption({ label: bin.path });
      expect(await overflow()).toEqual([0, 0, 0]);
      await list.getByRole("button", { exact: true, name: "Return" }).click();
      await select.waitFor({ state: "detached" });
      expect(await flash.innerText()).toContain(
        `${unit.name} returned to ${bin.path}.`,
      );
      expect(await select.count()).toBe(0);
      expect(await overflow()).toEqual([0, 0, 0]);
    });
  });

  it("shows needed and assigned stock on a narrow phone and cancels the change by keyboard", async () => {
    const room = await stockRoom();
    const listing = await addDailyRig(room.api, "Summer stage");
    await bookTwoDates(room.api, listing.id);
    const item = await addBulkItem(room);
    const path = `${LIST}/${item.id}`;
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 740, width: 320 });
      await page.goto(path);
      await page
        .locator('select[name="listingId"]')
        .selectOption(String(listing.id));
      await page.getByRole("button", { name: "Link listing" }).press("Enter");
      const changes = page.locator("[data-booking-id]");
      await changes.first().waitFor();
      for (const [index, needed] of ["2", "3"].entries()) {
        const counts = changes.nth(index).locator("td.col-quantity");
        const labels = await counts.evaluateAll((cells) =>
          cells.map((cell) => [
            cell.getAttribute("data-label"),
            cell.textContent,
          ]),
        );
        expect(labels).toEqual([
          ["Needed before", "0"],
          ["Needed after", needed],
          ["Assigned before", "0"],
          ["Assigned after", "0"],
        ]);
      }
      expect(
        await changes
          .locator(".table-scroll")
          .evaluateAll((tables) =>
            tables.map((table) => table.scrollWidth - table.clientWidth),
          ),
      ).toEqual([0, 0]);
      await page.getByRole("button", { name: "Confirm change" }).press("Tab");
      await page.keyboard.press("Enter");
      await page.waitForURL(`**${path}`);
      expect(await page.getByText("No listings linked yet.").isVisible()).toBe(
        true,
      );
    });
  });

  it("finds stock by SKU and keeps its location before the work on a phone", async () => {
    const room = await stockRoom();
    const { body } = PREVIEW_STOCK_ITEMS[0];
    await addItem(room.api, itemBody(room, body));

    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 844, width: 390 });
      await page.goto(LIST);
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

      await page.setViewportSize({ height: 844, width: 390 });
      await rail.getByRole("link", { name: room.bin.path }).click();
      await page.getByRole("link", { name: "View stock here" }).click();
      const quantity = page.locator('select[name="quantity"]');
      expect(await quantity.inputValue()).toBe("on_hand");
      expect(await page.getByRole("cell", { name: body.sku }).isVisible()).toBe(
        true,
      );
      await page.getByRole("checkbox", { name: "Checked out" }).check();
      await page.getByRole("button", { exact: true, name: "Filter" }).click();
      expect(await quantity.inputValue()).toBe("on_hand");
      expect(await page.getByRole("cell", { name: body.sku }).count()).toBe(0);
      const bad = await page.goto("/admin/stock/items?quantity=invalid-stock");
      expect(bad?.status()).toBe(400);
      expect(await page.getByText(/invalid-stock/).isVisible()).toBe(true);
      expect(
        await page.getByRole("link", { name: "Print labels" }).count(),
      ).toBe(0);
    });
  });
});
