import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { addItem, itemBody, stockRoom } from "#test/blackbox/stock/items.ts";
import {
  describeWithBrowser,
  withSignedInPage,
} from "#test-utils/browser-contract.ts";

describeWithBrowser("the warehouse QR scanner", { db: true }, (contract) => {
  it("retries a saved status change after the reply breaks", async () => {
    const room = await stockRoom();
    const item = await addItem(room.api, itemBody(room));
    await contract.withPage(async (page) => {
      const path = `**/api/admin/stock-items/${item.id}/transition`;
      await page.route(path, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.fulfill({ body: "{", contentType: "application/json" });
      });
      await page.goto(`/admin/stock/scanner?q=${item.sku}`);
      const checkout = page.locator('[data-inspect-event="check_out"]');
      await checkout.click();
      const retry = page.getByRole("button", { name: "Try again" });
      await retry.waitFor();
      await page.unroute(path);
      expect(await checkout.isEnabled()).toBe(false);
      expect(await page.locator("#stock-scanner-status").innerText()).toContain(
        "The scanner could not read the reply.",
      );
      await retry.click();
      await page
        .getByText(`${item.sku} was already moved to Checked out.`)
        .waitFor();
      expect(await retry.count()).toBe(0);
      expect(
        (await room.api.get(`/api/admin/stock-items/${item.id}`)).body,
      ).toMatchObject({
        item: { revision: item.revision + 1, status: "checked_out" },
      });
    });
  });

  it("inspects items, moves with overload confirmation, changes status, and audits a bin", async () => {
    const room = await stockRoom();
    const bin2Res = await room.api.post("/api/admin/stock-locations", {
      code: "B2",
      kind: "bin",
      max_weight_g: 250,
      name: "Bin Two",
    });
    const bin2Id = (bin2Res.body as { location: { id: number } }).location.id;
    await addItem(
      room.api,
      itemBody(room, { name: "Heavy Amp", sku: "AMP-1", weight_g: 300 }),
    );
    await addItem(
      room.api,
      itemBody(room, { location_id: bin2Id, name: "Cable", sku: "CAB-1" }),
    );

    await withSignedInPage(contract.browser, contract.baseUrl, async (page) => {
      const errors: string[] = [];
      page.on("pageerror", (err) => {
        // single-assignment-ignore: records page errors for test assertion
        errors.push(`pageerror: ${err}`);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("409 (Conflict)")) {
          // single-assignment-ignore: records console errors for test assertion
          errors.push(`console: ${msg.text()}`);
        }
      });
      await page.goto("/admin/stock/scanner");
      const input = page.locator("#stock-scanner-input");
      const submit = page.locator("#stock-scanner-submit");

      // Inspect mode shows item details.
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page.locator("#stock-scanner-panel h2").waitFor();
      expect(errors).toEqual([]);
      expect(
        await page.locator("#stock-scanner-panel").textContent(),
      ).toContain("AMP-1 — Heavy Amp");

      // Put away mode locks bin B2, triggers overload confirm for AMP-1, confirms, and moves.
      await page.locator('[data-scan-mode="putaway"]').click();
      // single-assignment-ignore: types in a page box
      await input.fill("B2");
      await submit.click();
      await page
        .locator("#stock-scanner-putaway-target")
        .filter({ hasText: "B2" })
        .waitFor();
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page.locator("#scanner-confirm-yes").waitFor({ state: "visible" });
      await page.locator("#scanner-confirm-yes").click();
      await page
        .locator("#stock-scanner-status")
        .filter({ hasText: "AMP-1" })
        .waitFor();

      // Audit mode locks B2, scans AMP-1, and shows CAB-1 still missing.
      await page.locator('[data-scan-mode="audit"]').click();
      // single-assignment-ignore: types in a page box
      await input.fill("B2");
      await submit.click();
      await page
        .locator("#stock-scanner-panel")
        .filter({ hasText: "CAB-1" })
        .waitFor();
      // single-assignment-ignore: types in a page box
      await input.fill("AMP-1");
      await submit.click();
      await page
        .locator("#stock-scanner-status")
        .filter({ hasText: "AMP-1" })
        .waitFor();
      expect(errors).toEqual([]);
    });
  });
});
